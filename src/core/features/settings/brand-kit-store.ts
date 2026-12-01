import type {BrandKit, BrandKitSettings} from './brand-kit';

export async function loadBrandKit(db: D1Database): Promise<BrandKitSettings> {
  const row = await db.prepare('SELECT kit_json,updated_at FROM brand_kit WHERE id=1')
    .first<{kit_json:string;updated_at:number}>();
  return row ? {kit:JSON.parse(row.kit_json) as BrandKit,version:row.updated_at} : {kit:null,version:0};
}
