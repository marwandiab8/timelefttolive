import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WeeklyReviewCard, clearReviewDraft, describeReviewCard, readReviewDraft, writeReviewDraft } from './WeeklyReview.jsx';
import { WeekReviewSummary } from './CalendarDrilldown.jsx';

// Squares start on Thursdays in 2026 for this birthday: Nov 19 to 25 is last week on Nov 26, Nov 26 to Dec 2 this week.
const birthDate = '1985-03-12';
const calendar = { id: 'c1', birthDate };

describe('describeReviewCard', () => {
  it('asks about last week, reminding you of the intention you set for it', () => {
    const card = describeReviewCard({ birthDate, today: '2026-11-26', reviews: { '2026-11-12': { intention: 'Call Mom on Sunday' } }, skipped: [] });
    expect(card).toMatchObject({ state: 'due', headline: 'How was last week?', week: { start: '2026-11-19', end: '2026-11-25' } });
    expect(card.lines).toEqual([expect.stringContaining('Nov'), 'You meant to: Call Mom on Sunday']);
  });

  it('carries last week’s intention into this week once it is reviewed', () => {
    const reviews = {
      '2026-11-12': { weekStart: '2026-11-12', rating: 3 },
      '2026-11-19': { weekStart: '2026-11-19', weekEnd: '2026-11-25', rating: 4, intention: 'Gym three times' }
    };
    const card = describeReviewCard({ birthDate, today: '2026-11-28', reviews, skipped: [] });
    expect(card).toMatchObject({ state: 'done', headline: 'This week: Gym three times', week: { start: '2026-11-19' } });
    expect(card.lines).toEqual([expect.stringMatching(/^Last week, .* was good$/), '2 weeks reviewed in a row']);
  });

  it('asks about this week on its last day, then points to the next one', () => {
    const reviews = { '2026-11-19': { rating: 4 } };
    expect(describeReviewCard({ birthDate, today: '2026-12-02', reviews, skipped: [] })).toMatchObject({ state: 'due', headline: 'This week ends today. How was it?' });
    const done = describeReviewCard({ birthDate, today: '2026-12-02', reviews: { ...reviews, '2026-11-26': { rating: 5, intention: 'Cottage plans' } }, skipped: [] });
    expect(done).toMatchObject({ state: 'done', headline: 'Next week: Cottage plans', lines: ['2 weeks reviewed in a row'] });
  });

  it('stays quiet after a skip, and says the rating when there is no intention', () => {
    expect(describeReviewCard({ birthDate, today: '2026-11-26', reviews: {}, skipped: ['2026-11-19'] })).toBeNull();
    expect(describeReviewCard({ birthDate, today: '2026-11-26', reviews: { '2026-11-19': { rating: 2 } }, skipped: [] }))
      .toMatchObject({ headline: 'Last week was meh', lines: ['1 week reviewed in a row'] });
  });
});

describe('WeeklyReviewCard', () => {
  it('offers to review or skip the week', () => {
    const html = renderToStaticMarkup(<WeeklyReviewCard calendar={calendar} today="2026-11-26" reviews={{}} onOpen={() => {}} />);
    expect(html).toContain('How was last week?');
    expect(html).toContain('Review the week');
    expect(html).toContain('Skip');
  });

  it('offers to edit once the week is reviewed', () => {
    const html = renderToStaticMarkup(<WeeklyReviewCard calendar={calendar} today="2026-11-26" reviews={{ '2026-11-19': { rating: 4, intention: 'Sleep by 11' } }} onOpen={() => {}} />);
    expect(html).toContain('This week: Sleep by 11');
    expect(html).toContain('Edit the review');
    expect(html).not.toContain('Skip');
  });
});

describe('review drafts', () => {
  const memoryStorage = () => {
    const items = new Map();
    return {
      items,
      getItem: (key) => (items.has(key) ? items.get(key) : null),
      setItem: (key, value) => items.set(key, String(value)),
      removeItem: (key) => items.delete(key)
    };
  };
  const typed = { rating: '4', mattered: 'Long talk with Charlie', moment: '', intention: 'Gym twice', intentionKept: '', shareWithViewers: false };

  it('brings back what was typed but not saved, for that calendar and week only', () => {
    const storage = memoryStorage();
    writeReviewDraft('c1', '2026-11-26', typed, null, storage, 1000);
    expect(readReviewDraft('c1', '2026-11-26', null, storage)).toEqual(typed);
    expect(readReviewDraft('c1', '2026-11-19', null, storage)).toBeNull();
    expect(readReviewDraft('c2', '2026-11-26', null, storage)).toBeNull();
  });

  it('keeps a change to only the sharing choice', () => {
    const storage = memoryStorage();
    const saved = { rating: 4, mattered: 'Work', visibility: 'ownerOnly', updatedAt: { toMillis: () => 500 } };
    writeReviewDraft('c1', '2026-11-26', { rating: '4', mattered: 'Work', shareWithViewers: true }, saved, storage, 1000);
    expect(readReviewDraft('c1', '2026-11-26', saved, storage)).toMatchObject({ shareWithViewers: true });
  });

  it('keeps no draft that says the same as the saved review', () => {
    const storage = memoryStorage();
    const saved = { rating: 4, mattered: 'Long talk with Charlie', intention: 'Gym twice', visibility: 'ownerOnly' };
    writeReviewDraft('c1', '2026-11-26', typed, saved, storage, 1000);
    expect(storage.items.size).toBe(0);
  });

  it('drops a draft once the review has been saved since, here or on another device', () => {
    const storage = memoryStorage();
    writeReviewDraft('c1', '2026-11-26', typed, null, storage, 1000);
    const savedLater = { rating: 2, mattered: 'From the phone', updatedAt: { toMillis: () => 2000 } };
    expect(readReviewDraft('c1', '2026-11-26', savedLater, storage)).toBeNull();
    expect(storage.items.size).toBe(0);
  });

  it('keeps a draft newer than the saved review, and clears it on request', () => {
    const storage = memoryStorage();
    const savedEarlier = { rating: 3, mattered: 'Short', updatedAt: { toMillis: () => 500 } };
    writeReviewDraft('c1', '2026-11-26', typed, savedEarlier, storage, 1000);
    expect(readReviewDraft('c1', '2026-11-26', savedEarlier, storage)).toEqual(typed);
    clearReviewDraft('c1', '2026-11-26', storage);
    expect(readReviewDraft('c1', '2026-11-26', savedEarlier, storage)).toBeNull();
  });

  it('ignores a broken draft and works with no storage at all', () => {
    const storage = memoryStorage();
    storage.setItem('weeklyReviewDraft:c1:2026-11-26', '{not json');
    expect(readReviewDraft('c1', '2026-11-26', null, storage)).toBeNull();
    expect(readReviewDraft('c1', '2026-11-26', null, null)).toBeNull();
    expect(() => writeReviewDraft('c1', '2026-11-26', typed, null, null)).not.toThrow();
  });
});

describe('WeekReviewSummary', () => {
  it('shows the rating, the words, the intention and the numbers', () => {
    const html = renderToStaticMarkup(<WeekReviewSummary review={{
      rating: 5,
      mattered: 'Wings with the boys',
      moment: 'Charlie talked the whole way home',
      intention: 'Gym three times',
      numbers: { trackedSeconds: 3600, categories: [{ label: 'Sleep', seconds: 3600 }], targets: [], daysWithKids: 4, journalDays: 2, dayCount: 7 }
    }} />);
    expect(html).toContain('The week was great');
    expect(html).toContain('Wings with the boys');
    expect(html).toContain('Charlie talked the whole way home');
    expect(html).toContain('Intention for the next week: Gym three times');
    expect(html).toContain('4 days with the boys');
  });
});
