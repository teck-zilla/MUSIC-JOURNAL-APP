'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import {
  INSIGHTS_RANGES,
  type InsightsRange,
} from '@/lib/cache-tags';
import { wipeClientCaches } from '@/lib/client-cache';
import { moodLabelFor } from '@/lib/entry-constants';
import {
  formatHourRange,
  INSIGHTS_RANGE_LABELS,
  type InsightsResponse,
} from '@/lib/insights';
import {
  memberCacheKey,
  readMemberCache,
  saveMemberCache,
} from '@/lib/offline-store';

type InsightsClientProps = {
  memberId: string;
  initialData: InsightsResponse;
};

type ChartViewKey = 'moods' | 'ratings' | 'artists' | 'genres';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readError(value: unknown): string | null {
  if (!isRecord(value) || !('error' in value)) return null;
  return typeof value.error === 'string' ? value.error : null;
}

function isInsightsPayload(value: unknown): value is InsightsResponse {
  return (
    isRecord(value) &&
    typeof value.range === 'string' &&
    typeof value.entryCount === 'number' &&
    Array.isArray(value.moodBreakdown) &&
    Array.isArray(value.ratingDistribution) &&
    isRecord(value.habits)
  );
}

function subscribeOnlineStatus(callback: () => void): () => void {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

function getClientOnlineSnapshot(): boolean {
  return navigator.onLine;
}

function getServerOnlineSnapshot(): boolean {
  return true;
}

export function InsightsClient({
  memberId,
  initialData,
}: InsightsClientProps) {
  const router = useRouter();
  const isOnline = useSyncExternalStore(
    subscribeOnlineStatus,
    getClientOnlineSnapshot,
    getServerOnlineSnapshot,
  );

  const [data, setData] = useState<InsightsResponse>(initialData);
  const [selectedRange, setSelectedRange] = useState<InsightsRange>(
    initialData.range,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showTable, setShowTable] = useState<Record<ChartViewKey, boolean>>({
    moods: false,
    ratings: false,
    artists: false,
    genres: false,
  });

  const isFirstRangeRender = useRef(true);

  // Cache latest Insights bundle in member-keyed IndexedDB for offline reads (FR-39, FR-40).
  useEffect(() => {
    if (!isOnline) return;
    const key = memberCacheKey('insights', memberId, data.range);
    void saveMemberCache(key, memberId, data);
  }, [data, isOnline, memberId]);

  useEffect(() => {
    if (isFirstRangeRender.current) {
      isFirstRangeRender.current = false;
      return;
    }

    let cancelled = false;

    async function loadRange() {
      const cacheKey = memberCacheKey('insights', memberId, selectedRange);

      if (!isOnline) {
        const cached = await readMemberCache<InsightsResponse>(
          cacheKey,
          memberId,
        );
        if (cancelled) return;
        if (cached && isInsightsPayload(cached)) {
          setData(cached);
          setError(null);
        } else {
          setError(
            'Offline. This range has not been saved on this device yet.',
          );
        }
        return;
      }

      setLoading(true);
      setError(null);

      try {
        const response = await fetch(
          `/api/insights?range=${encodeURIComponent(selectedRange)}`,
          { method: 'GET', cache: 'no-store' },
        );

        if (response.status === 401) {
          await wipeClientCaches();
          router.replace('/signin');
          return;
        }

        const body: unknown = await response.json().catch(() => null);
        if (cancelled) return;

        if (!response.ok || !isInsightsPayload(body)) {
          setError(readError(body) ?? 'Could not load Insights right now.');
          return;
        }

        setData(body);
        void saveMemberCache(cacheKey, memberId, body);
      } catch {
        if (cancelled) return;
        const cached = await readMemberCache<InsightsResponse>(
          cacheKey,
          memberId,
        );
        if (cached && isInsightsPayload(cached)) {
          setData(cached);
          setError(null);
        } else {
          setError('Could not load Insights right now.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadRange();
    return () => {
      cancelled = true;
    };
  }, [isOnline, memberId, router, selectedRange]);

  function toggleChartTable(key: ChartViewKey) {
    setShowTable((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  }

  const maxRatingCount = Math.max(
    1,
    ...data.ratingDistribution.map((item) => item.count),
  );
  const maxArtistCount = Math.max(
    1,
    ...data.topArtists.map((item) => item.entryCount),
  );
  const maxGenreCount = Math.max(
    1,
    ...data.topGenres.map((item) => item.entryCount),
  );

  return (
    <div className="stack">
      <div className="journal-top-bar">
        <h1>Insights</h1>
        <div
          role="group"
          aria-label="Insights date range"
          className="chip-group"
        >
          {INSIGHTS_RANGES.map((range) => {
            const active = selectedRange === range;
            return (
              <button
                key={range}
                type="button"
                className={`chip-toggle${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => setSelectedRange(range)}
              >
                {INSIGHTS_RANGE_LABELS[range]}
              </button>
            );
          })}
        </div>
      </div>

      {!isOnline && (
        <div role="status" className="offline-banner">
          Offline. Showing saved data.
        </div>
      )}

      {error && (
        <p role="alert" className="alert">
          {error}
        </p>
      )}

      {loading && (
        <p role="status" aria-live="polite" className="muted">
          Updating insights…
        </p>
      )}

      {!data.hasEnoughEntries ? (
        <section className="card stack" aria-labelledby="insights-progress-heading">
          <h2 id="insights-progress-heading" className="section-subheading">
            {data.entryCount} of {data.minEntriesRequired} entries
          </h2>
          <p className="muted">
            Log at least {data.minEntriesRequired} entries in{' '}
            {INSIGHTS_RANGE_LABELS[data.range].toLowerCase()} to unlock your
            mood breakdown, rating charts, and listening habits.
          </p>
          {data.totalEntryCount >= data.minEntriesRequired ? (
            <p className="muted">
              You have {data.totalEntryCount} entries overall. Try switching to
              a wider range like 90 days or All.
            </p>
          ) : (
            <div>
              <Link href="/search" className="button-primary">
                Search songs to log
              </Link>
            </div>
          )}
        </section>
      ) : (
        <>
          <section className="card stack" aria-labelledby="habits-heading">
            <h2 id="habits-heading" className="section-subheading">
              Listening habits
            </h2>
            <dl className="metrics-grid">
              <div className="metric-card">
                <dt className="muted">Entries per week</dt>
                <dd className="metric-value">{data.habits.entriesPerWeek}</dd>
              </div>
              <div className="metric-card">
                <dt className="muted">Current streak</dt>
                <dd className="metric-value">
                  {data.habits.currentStreakDays}{' '}
                  {data.habits.currentStreakDays === 1 ? 'day' : 'days'}
                </dd>
              </div>
              <div className="metric-card">
                <dt className="muted">Busiest hour ({data.timezone})</dt>
                <dd className="metric-value">
                  {data.habits.busiestHour !== null
                    ? formatHourRange(data.habits.busiestHour)
                    : 'None yet'}
                </dd>
              </div>
              <div className="metric-card">
                <dt className="muted">Most used listening context</dt>
                <dd className="metric-value">
                  {data.habits.mostUsedContext ?? 'None yet'}
                </dd>
              </div>
              <div className="metric-card">
                <dt className="muted">Preview plays this week</dt>
                <dd className="metric-value">
                  {data.habits.previewPlaysThisWeek}
                </dd>
              </div>
            </dl>
          </section>

          <section className="card stack" aria-labelledby="mood-chart-heading">
            <div className="chart-header">
              <div>
                <h2 id="mood-chart-heading" className="section-subheading">
                  Mood breakdown
                </h2>
                <p className="muted">
                  Entry share per mood across {data.entryCount} entries
                </p>
              </div>
              <button
                type="button"
                className="button-secondary"
                aria-pressed={showTable.moods}
                onClick={() => toggleChartTable('moods')}
              >
                {showTable.moods ? 'Show as chart' : 'Show as table'}
              </button>
            </div>

            {showTable.moods ? (
              <table className="insights-table">
                <thead>
                  <tr>
                    <th scope="col">Mood</th>
                    <th scope="col">Entries</th>
                    <th scope="col">Share</th>
                  </tr>
                </thead>
                <tbody>
                  {data.moodBreakdown.map((item) => (
                    <tr key={item.mood}>
                      <td>{moodLabelFor(item.mood)}</td>
                      <td>{item.entryCount}</td>
                      <td>{item.sharePercent}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <ul className="bar-chart-list">
                {data.moodBreakdown.map((item) => (
                  <li key={item.mood} className="bar-row">
                    <div className="bar-row-meta">
                      <span>{moodLabelFor(item.mood)}</span>
                      <span className="muted">
                        {item.sharePercent}% ({item.entryCount})
                      </span>
                    </div>
                    <div className="bar-track" aria-hidden="true">
                      <div
                        className="bar-fill"
                        style={{ width: `${item.sharePercent}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            className="card stack"
            aria-labelledby="rating-chart-heading"
          >
            <div className="chart-header">
              <div>
                <h2 id="rating-chart-heading" className="section-subheading">
                  Rating distribution
                </h2>
                <p className="muted">
                  Average rating:{' '}
                  <strong>
                    {data.averageRating !== null
                      ? `${data.averageRating.toFixed(2)} / 5`
                      : '—'}
                  </strong>
                </p>
              </div>
              <button
                type="button"
                className="button-secondary"
                aria-pressed={showTable.ratings}
                onClick={() => toggleChartTable('ratings')}
              >
                {showTable.ratings ? 'Show as chart' : 'Show as table'}
              </button>
            </div>

            {showTable.ratings ? (
              <table className="insights-table">
                <thead>
                  <tr>
                    <th scope="col">Stars</th>
                    <th scope="col">Entries</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.ratingDistribution].reverse().map((item) => (
                    <tr key={item.rating}>
                      <td>
                        {item.rating} {item.rating === 1 ? 'star' : 'stars'}
                      </td>
                      <td>{item.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <ul className="bar-chart-list">
                {[...data.ratingDistribution].reverse().map((item) => {
                  const widthPercent = Math.round(
                    (item.count / maxRatingCount) * 100,
                  );
                  return (
                    <li key={item.rating} className="bar-row">
                      <div className="bar-row-meta">
                        <span>
                          {item.rating} {item.rating === 1 ? 'star' : 'stars'}
                        </span>
                        <span className="muted">{item.count}</span>
                      </div>
                      <div className="bar-track" aria-hidden="true">
                        <div
                          className="bar-fill"
                          style={{ width: `${widthPercent}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section
            className="card stack"
            aria-labelledby="artists-chart-heading"
          >
            <div className="chart-header">
              <h2 id="artists-chart-heading" className="section-subheading">
                Top 5 artists
              </h2>
              <button
                type="button"
                className="button-secondary"
                aria-pressed={showTable.artists}
                onClick={() => toggleChartTable('artists')}
              >
                {showTable.artists ? 'Show as chart' : 'Show as table'}
              </button>
            </div>

            {data.topArtists.length === 0 ? (
              <p className="muted">No artists logged in this range yet.</p>
            ) : showTable.artists ? (
              <table className="insights-table">
                <thead>
                  <tr>
                    <th scope="col">Artist</th>
                    <th scope="col">Entries</th>
                    <th scope="col">Average rating</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topArtists.map((artist) => (
                    <tr key={artist.name}>
                      <td>{artist.name}</td>
                      <td>{artist.entryCount}</td>
                      <td>{artist.averageRating.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <ul className="bar-chart-list">
                {data.topArtists.map((artist) => {
                  const widthPercent = Math.round(
                    (artist.entryCount / maxArtistCount) * 100,
                  );
                  return (
                    <li key={artist.name} className="bar-row">
                      <div className="bar-row-meta">
                        <span>{artist.name}</span>
                        <span className="muted">
                          {artist.entryCount}{' '}
                          {artist.entryCount === 1 ? 'entry' : 'entries'} ·{' '}
                          {artist.averageRating.toFixed(2)} avg
                        </span>
                      </div>
                      <div className="bar-track" aria-hidden="true">
                        <div
                          className="bar-fill"
                          style={{ width: `${widthPercent}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section
            className="card stack"
            aria-labelledby="genres-chart-heading"
          >
            <div className="chart-header">
              <h2 id="genres-chart-heading" className="section-subheading">
                Top 5 genres
              </h2>
              <button
                type="button"
                className="button-secondary"
                aria-pressed={showTable.genres}
                onClick={() => toggleChartTable('genres')}
              >
                {showTable.genres ? 'Show as chart' : 'Show as table'}
              </button>
            </div>

            {data.topGenres.length === 0 ? (
              <p className="muted">No genres logged in this range yet.</p>
            ) : showTable.genres ? (
              <table className="insights-table">
                <thead>
                  <tr>
                    <th scope="col">Genre</th>
                    <th scope="col">Entries</th>
                    <th scope="col">Average rating</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topGenres.map((genre) => (
                    <tr key={genre.name}>
                      <td>{genre.name}</td>
                      <td>{genre.entryCount}</td>
                      <td>{genre.averageRating.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <ul className="bar-chart-list">
                {data.topGenres.map((genre) => {
                  const widthPercent = Math.round(
                    (genre.entryCount / maxGenreCount) * 100,
                  );
                  return (
                    <li key={genre.name} className="bar-row">
                      <div className="bar-row-meta">
                        <span>{genre.name}</span>
                        <span className="muted">
                          {genre.entryCount}{' '}
                          {genre.entryCount === 1 ? 'entry' : 'entries'} ·{' '}
                          {genre.averageRating.toFixed(2)} avg
                        </span>
                      </div>
                      <div className="bar-track" aria-hidden="true">
                        <div
                          className="bar-fill"
                          style={{ width: `${widthPercent}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
