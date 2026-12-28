'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { SHARE_PRIVACY_LINE } from '@/lib/community';
import {
  CONTEXT_CHIPS,
  MAX_CONTEXT_LENGTH,
  MAX_MOODS,
  MAX_NOTE_LENGTH,
  MAX_RATING,
  MIN_RATING,
  MOOD_OPTIONS,
  isValidListenedAtDate,
  parseLocalDateTimeToIso,
  toLocalDateTimeInputValue,
  type MoodValue,
} from '@/lib/entry-constants';
import type { SongSearchResult } from '@/lib/song-display';

export type JournalEntryDraft = {
  clientId: string;
  song: SongSearchResult;
  rating: number;
  moods: MoodValue[];
  context: string;
  note: string;
  listenedAt: string;
  shared?: boolean;
  saveMs?: number;
};

type JournalModalProps = {
  song: SongSearchResult;
  initialDraft?: JournalEntryDraft | null;
  mode?: 'create' | 'edit';
  shareDisabled?: boolean;
  onClose: () => void;
  onSave: (draft: JournalEntryDraft) => void;
};

function makeClientUuid(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  // Fallback RFC 4122 v4 UUID if randomUUID is unavailable.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const random = Math.floor(Math.random() * 16);
    const value = char === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function JournalModal({
  song,
  initialDraft = null,
  mode = 'create',
  shareDisabled = false,
  onClose,
  onSave,
}: JournalModalProps) {
  const [rating, setRating] = useState<number>(initialDraft?.rating ?? 0);
  const [moods, setMoods] = useState<MoodValue[]>(initialDraft?.moods ?? []);
  const [context, setContext] = useState<string>(initialDraft?.context ?? '');
  const [note, setNote] = useState<string>(initialDraft?.note ?? '');
  const [shared, setShared] = useState<boolean>(initialDraft?.shared ?? false);
  const [listenedAtInput, setListenedAtInput] = useState<string>(() =>
    toLocalDateTimeInputValue(
      initialDraft ? new Date(initialDraft.listenedAt) : new Date(),
    ),
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  const [openedAt] = useState<number>(() => Date.now());
  const [clientId] = useState<string>(
    () => initialDraft?.clientId ?? makeClientUuid(),
  );

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  function toggleMood(mood: MoodValue) {
    setValidationError(null);
    setMoods((current) => {
      if (current.includes(mood)) {
        return current.filter((item) => item !== mood);
      }
      if (current.length >= MAX_MOODS) {
        return current;
      }
      return [...current, mood];
    });
  }

  function toggleContextChip(chip: string) {
    setContext((current) => (current.trim() === chip ? '' : chip));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setValidationError(null);

    if (rating < MIN_RATING || rating > MAX_RATING) {
      setValidationError('Choose a star rating from 1 to 5.');
      return;
    }
    if (moods.length < 1 || moods.length > MAX_MOODS) {
      setValidationError('Choose between 1 and 3 moods.');
      return;
    }

    const trimmedContext = context.trim();
    if (trimmedContext.length > MAX_CONTEXT_LENGTH) {
      setValidationError(
        `Listening context must be ${MAX_CONTEXT_LENGTH} characters or fewer.`,
      );
      return;
    }

    const trimmedNote = note.trim();
    if (trimmedNote.length > MAX_NOTE_LENGTH) {
      setValidationError(
        `Note must be ${MAX_NOTE_LENGTH} characters or fewer.`,
      );
      return;
    }

    const isoListenedAt = parseLocalDateTimeToIso(listenedAtInput);
    if (!isoListenedAt || !isValidListenedAtDate(new Date(isoListenedAt))) {
      setValidationError(
        'Listened at must be between 1 January 2000 and 5 minutes from now.',
      );
      return;
    }

    const saveMs = Math.max(0, Date.now() - openedAt);

    onSave({
      clientId,
      song,
      rating,
      moods,
      context: trimmedContext,
      note: trimmedNote,
      listenedAt: isoListenedAt,
      shared,
      saveMs,
    });
  }

  return (
    <div
      className="song-detail-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="journal-modal-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="song-detail-dialog stack">
        <div className="song-detail-header">
          <div>
            <h2 id="journal-modal-title">
              {mode === 'edit' ? 'Edit journal entry' : 'Log journal entry'}
            </h2>
            <p className="muted">
              <strong>{song.title}</strong> — {song.artist}
              {song.album ? ` · ${song.album}` : ''}
            </p>
          </div>
          <button
            type="button"
            className="button-secondary"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <form className="stack" onSubmit={handleSubmit}>
          {/* Star rating radio group (FR-16, NFR-2) */}
          <fieldset className="rating-fieldset">
            <legend>Star rating (required)</legend>
            <div className="rating-group">
              {[1, 2, 3, 4, 5].map((value) => {
                const checked = rating === value;
                const filled = value <= rating;
                return (
                  <label
                    key={value}
                    className={`star-radio-label${filled ? ' is-filled' : ''}${checked ? ' is-selected' : ''}`}
                  >
                    <input
                      type="radio"
                      name="journal-rating"
                      value={value}
                      checked={checked}
                      onChange={() => {
                        setValidationError(null);
                        setRating(value);
                      }}
                      className="sr-only"
                    />
                    <span aria-hidden="true">★</span>
                    <span>
                      {value} {value === 1 ? 'star' : 'stars'}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {/* Mood toggle chips (FR-17, NFR-2) */}
          <div className="stack">
            <span id="journal-moods-label" className="field-label">
              Moods — pick 1 to 3 ({moods.length}/{MAX_MOODS})
            </span>
            <div
              role="group"
              aria-labelledby="journal-moods-label"
              className="chip-group"
            >
              {MOOD_OPTIONS.map((option) => {
                const selected = moods.includes(option.value);
                const disablePick = !selected && moods.length >= MAX_MOODS;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={`chip-toggle${selected ? ' is-active' : ''}`}
                    aria-pressed={selected}
                    disabled={disablePick}
                    onClick={() => toggleMood(option.value)}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Listening context chips + custom text box (FR-18) */}
          <div className="stack">
            <label htmlFor="journal-context" className="field-label">
              Listening context (optional, {context.trim().length}/
              {MAX_CONTEXT_LENGTH})
            </label>
            <div className="chip-group" role="group" aria-label="Context suggestions">
              {CONTEXT_CHIPS.map((chip) => {
                const selected = context.trim() === chip;
                return (
                  <button
                    key={chip}
                    type="button"
                    className={`chip-toggle${selected ? ' is-active' : ''}`}
                    aria-pressed={selected}
                    onClick={() => toggleContextChip(chip)}
                  >
                    {chip}
                  </button>
                );
              })}
            </div>
            <input
              id="journal-context"
              type="text"
              className="field-input"
              maxLength={MAX_CONTEXT_LENGTH}
              placeholder="Or type your own context (up to 40 characters)"
              value={context}
              onChange={(event) => setContext(event.target.value)}
            />
          </div>

          {/* Journal reflection note (FR-19) */}
          <div className="stack">
            <label htmlFor="journal-note" className="field-label">
              Note (optional, {note.trim().length}/{MAX_NOTE_LENGTH})
            </label>
            <textarea
              id="journal-note"
              className="field-textarea"
              rows={4}
              maxLength={MAX_NOTE_LENGTH}
              placeholder="What stood out about this song?"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          {/* Listened at timestamp (FR-15) */}
          <div className="stack">
            <label htmlFor="journal-listened-at" className="field-label">
              Listened at
            </label>
            <input
              id="journal-listened-at"
              type="datetime-local"
              className="field-input"
              required
              min="2000-01-01T00:00"
              value={listenedAtInput}
              onChange={(event) => setListenedAtInput(event.target.value)}
            />
          </div>

          {/* Community group share toggle — off by default (FR-35) */}
          <div className="share-toggle-box">
            <label className="row" htmlFor="journal-share-toggle">
              <input
                id="journal-share-toggle"
                type="checkbox"
                checked={shared}
                disabled={shareDisabled}
                onChange={(event) => setShared(event.target.checked)}
              />
              <span className="field-label">
                Share with Music Story Community
              </span>
            </label>
            <p className="muted">{SHARE_PRIVACY_LINE}</p>
            {shareDisabled ? (
              <p className="muted">
                Offline. Sharing is available when you are back online.
              </p>
            ) : null}
          </div>

          {validationError ? (
            <p role="alert" className="alert">
              {validationError}
            </p>
          ) : null}

          <div className="row">
            <button type="submit" className="button-primary">
              {mode === 'edit' ? 'Save changes' : 'Save entry'}
            </button>
            <button
              type="button"
              className="button-secondary"
              onClick={onClose}
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
