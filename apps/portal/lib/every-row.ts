/** Reading every row of a report in pages, so no total stops at a cap (Stage 6; shared). */
/**
 * Every row a report adds up, read a thousand at a time by id, with no cap:
 * a total that stopped at the first few thousand rows would be wrong without
 * saying so. Sort afterwards where the order matters.
 */
const BATCH = 1000;
export async function everyRow<T extends { id: string }>(read: (page: { take: number; orderBy: { id: 'asc' }; cursor?: { id: string }; skip?: number }) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const rows = await read({ take: BATCH, orderBy: { id: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    out.push(...rows);
    if (rows.length < BATCH) return out;
    cursor = rows[rows.length - 1]!.id;
  }
}

/** Ids in groups small enough for one `in` list each. */
export function inGroups<T>(ids: readonly T[], size = 5000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
