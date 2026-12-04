/** Module-level helpers shared by SetsTab (view) and useSetsTab (logic). */

export const WORDS_PER_MINUTE = 150;

export function textWordDuration(text) {
  if (!text) return 0;
  const words = text.trim().split(/\s+/).length;
  return (words / WORDS_PER_MINUTE) * 60;
}
