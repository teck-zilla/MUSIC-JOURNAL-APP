export const INSIGHTS_RANGES = ['7d', '30d', '90d', 'all'] as const;

export type InsightsRange = (typeof INSIGHTS_RANGES)[number];

// Member-scoped cache tags ensure invalidation targets only the acting member's derived caches (FR-30, PRD 7.5).
export function discoverTagForMember(userId: string): string {
  return `discover:${userId}`;
}

export function insightsTagsForMember(userId: string): string[] {
  return [
    `insights:${userId}`,
    ...INSIGHTS_RANGES.map((range) => `insights:${userId}:${range}`),
  ];
}
