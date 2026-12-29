import { authoredBody } from './authoring-content';
import { readEmailBlocks } from './email-blocks';
import { blockKey, ReusableBlockError } from './reusable-block-model';

type LinkedBlock = {id: string; position: number; block_json: string};

/** Only the original part of the saved letter can satisfy existing links.
 * A newly appended identical block cannot stand in for a deleted one. */
export function draftPlacementPositions(uses: LinkedBlock[], body: string, append?: {position: number; source: string}) {
  const saved = uses.length || append ? readEmailBlocks(authoredBody(body)) : [];
  let position = saved.length;
  // Canonicalization can change the number of preceding blocks or add
  // missing compliance content after the inserted block.
  if (append) {
    position = saved.length && blockKey(saved[saved.length - 1]) === append.source ? saved.length - 1 : append.position;
    if (!saved[position] || blockKey(saved[position]) !== append.source) {
      throw new ReusableBlockError('Check the email HTML. The new block must stay separate from the preceding content.');
    }
  }
  // Reserve unchanged links first. Match the remaining copies once each,
  // in their previous order, even when the same source occurs several times.
  const keys = saved.slice(0, position).map(blockKey);
  const occupied = new Set(uses.filter(use => keys[use.position] === use.block_json).map(use => use.position));
  const moves = [];
  let offset = saved.length;
  for (const use of uses) {
    offset = Math.max(offset, use.position + 1);
    if (keys[use.position] === use.block_json) continue;
    const at = keys.findIndex((key, index) => key === use.block_json && !occupied.has(index));
    if (at < 0) throw new ReusableBlockError('This email still links to a reusable block. Choose Keep independent copy before saving local changes, or update its reusable source.');
    occupied.add(at);
    moves.push({id: use.id, position: at});
  }
  return {position, moves, offset};
}

/** Keep swaps clear of the unique position constraint. Both steps belong
 * in the same guarded D1 batch as the change to the body. */
export function draftPlacementWrites(db: D1Database, guard: string, {moves, offset}: ReturnType<typeof draftPlacementPositions>) {
  if (!moves.length) return [];
  const json = JSON.stringify(moves);
  return [
    db.prepare(`UPDATE reusable_email_block_placements SET position=position+?
      WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?)) AND ${guard}`).bind(offset, json),
    db.prepare(`UPDATE reusable_email_block_placements AS p SET position=json_extract(m.value,'$.position')
      FROM json_each(?) AS m WHERE p.id=json_extract(m.value,'$.id') AND ${guard}`).bind(json),
  ];
}
