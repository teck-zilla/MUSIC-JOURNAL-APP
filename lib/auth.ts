import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { nextCookies } from 'better-auth/next-js';
import { Platform, type Prisma, type PrismaClient } from '@prisma/client';
import {
  resolveInitialTimezoneFromCookie,
  TIMEZONE_COOKIE_NAME,
} from '@/lib/account-privacy';
import {
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  DEVICE_COOKIE_NAME,
  buildTrustedOrigins,
  hashIpAddress,
  normalizeDisplayName,
  readCookie,
} from '@/lib/auth-helpers';
import { getEnv } from '@/lib/env';
import { prisma } from '@/lib/db';

type PrismaLike = PrismaClient | Prisma.TransactionClient;

type SocialProviders = NonNullable<BetterAuthOptions['socialProviders']>;

const PLATFORM_VALUES = Object.values(Platform);
const DEFAULT_GROUP_NAME = 'Music Story Community';

function buildSocialProviders(env: ReturnType<typeof getEnv>): SocialProviders {
  return {
    google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET },
    github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET },
    discord: { clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET },
  };
}

async function ensureDeviceForSession(
  db: PrismaLike,
  userId: string,
  cookieHeader: string | null | undefined,
  userAgent: string | null | undefined,
): Promise<{ deviceId: string; isNew: boolean }> {
  const cookieValue = readCookie(cookieHeader, DEVICE_COOKIE_NAME);
  if (cookieValue) {
    const existing = await db.device.findFirst({
      where: { id: cookieValue, userId, revokedAt: null },
      select: { id: true },
    });
    if (existing) {
      await db.device.update({
        where: { id: existing.id },
        data: { lastSeenAt: new Date() },
      });
      return { deviceId: existing.id, isNew: false };
    }
  }

  const device = await db.device.create({
    data: {
      userId,
      label: 'Device',
      userAgent: userAgent?.slice(0, 300) ?? null,
    },
    select: { id: true },
  });
  return { deviceId: device.id, isNew: true };
}

async function ensureFirstSignInData(db: PrismaLike, userId: string) {
  const existingConnections = await db.platformConnection.findMany({
    where: { userId },
    select: { platform: true },
  });
  const existing = new Set(existingConnections.map((c) => c.platform));
  const missing = PLATFORM_VALUES.filter((platform) => !existing.has(platform));
  if (missing.length > 0) {
    await db.platformConnection.createMany({
      data: missing.map((platform) => ({
        userId,
        platform,
        status: 'NOT_CONNECTED',
        simulated: true,
      })),
      skipDuplicates: true,
    });
  }

  const group = await db.group.upsert({
    where: { name: DEFAULT_GROUP_NAME },
    update: {},
    create: { name: DEFAULT_GROUP_NAME },
    select: { id: true },
  });
  await db.groupMember.upsert({
    where: { groupId_userId: { groupId: group.id, userId } },
    update: {},
    create: { groupId: group.id, userId },
  });
}

function buildAuthInstance(db: PrismaLike) {
  const env = getEnv();
  const useSecureCookies = env.BETTER_AUTH_URL.startsWith('https://');
  return betterAuth({
    appName: 'Music Story',
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: buildTrustedOrigins(
      env.BETTER_AUTH_URL,
      process.env.NODE_ENV,
    ),
    secret: env.BETTER_AUTH_SECRET,
    database: prismaAdapter(db, {
      provider: 'postgresql',
    }),
    socialProviders: buildSocialProviders(env),
    // Declare PRD 7.3 extra columns so Better Auth's adapter persists them instead of stripping them.
    user: {
      additionalFields: {
        displayName: { type: 'string', required: false, defaultValue: '' },
        timezone: { type: 'string', required: false, defaultValue: 'UTC' },
        tier: {
          type: 'string',
          required: false,
          defaultValue: 'FREE',
          input: false,
        },
        ageConfirmedAt: { type: 'date', required: false, input: false },
      },
    },
    session: {
      cookieCache: {
        enabled: false,
      },
      additionalFields: {
        deviceId: { type: 'string', required: false, input: false },
      },
    },
    advanced: {
      useSecureCookies,
      ipAddress: {
        disableIpTracking: true,
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            const cookieHeader =
              ctx?.headers?.get('cookie') ??
              ctx?.request?.headers.get('cookie');
            const initialTimezone = resolveInitialTimezoneFromCookie(
              readCookie(cookieHeader, TIMEZONE_COOKIE_NAME),
            );
            return {
              data: {
                displayName: normalizeDisplayName(user.name),
                timezone: initialTimezone,
                image: null,
                ageConfirmedAt: new Date(),
              },
            };
          },
          after: async (user) => {
            await ensureFirstSignInData(db, user.id);
          },
        },
      },
      session: {
        create: {
          before: async (session, ctx) => {
            // Preserve pre-linked deviceId & hashed IP when POST /api/device/activate creates a session in a transaction (PRD 7.3).
            const existingDeviceId =
              typeof session.deviceId === 'string' && session.deviceId.length > 0
                ? session.deviceId
                : null;
            const cookieHeader =
              ctx?.headers?.get('cookie') ??
              ctx?.request?.headers.get('cookie');
            const userAgent =
              ctx?.headers?.get('user-agent') ??
              ctx?.request?.headers.get('user-agent') ??
              (typeof session.userAgent === 'string'
                ? session.userAgent
                : null);

            if (existingDeviceId) {
              return {
                data: {
                  deviceId: existingDeviceId,
                  ipAddress:
                    typeof session.ipAddress === 'string'
                      ? session.ipAddress
                      : null,
                  userAgent: userAgent?.slice(0, 300) ?? null,
                },
              };
            }

            const forwardedFor =
              ctx?.headers?.get('x-forwarded-for') ??
              ctx?.request?.headers.get('x-forwarded-for');
            const ip = forwardedFor?.split(',')[0]?.trim() ?? null;
            const { deviceId, isNew } = await ensureDeviceForSession(
              db,
              session.userId,
              cookieHeader,
              userAgent,
            );
            if (isNew && ctx) {
              ctx.setCookie(DEVICE_COOKIE_NAME, deviceId, {
                httpOnly: true,
                secure: useSecureCookies,
                sameSite: 'lax',
                path: '/',
                maxAge: DEVICE_COOKIE_MAX_AGE_SECONDS,
              });
            }
            return {
              data: {
                deviceId,
                ipAddress: hashIpAddress(ip, env.CODE_PEPPER),
                userAgent: userAgent?.slice(0, 300) ?? null,
              },
            };
          },
        },
      },
    },
    plugins: [nextCookies()],
  });
}

let cachedAuth: ReturnType<typeof betterAuth> | undefined;

export function getAuth() {
  if (cachedAuth) return cachedAuth;
  cachedAuth = buildAuthInstance(prisma) as unknown as ReturnType<
    typeof betterAuth
  >;
  return cachedAuth;
}

// Used exclusively by POST /api/device/activate so internalAdapter.createSession shares the Prisma transaction (PRD 7.3, LG-5).
export function getAuthForTransaction(tx: Prisma.TransactionClient) {
  return buildAuthInstance(tx) as unknown as ReturnType<typeof betterAuth>;
}
