// Character set + texture atlas used to draw the portrait.

// Sparse -> dense. Brightness picks from this ramp.
export const RAMP = ['.', ':', '-', '~', '+', '=', '*', 'o', '%', 'S', '#', '8', '@'];
// Directional characters used where there is a strong edge.
export const EDGES = { v: '|', h: '-', up: '/', down: '\\' };
// Extra characters that only appear while the portrait is scrambling into place.
const SCRAMBLE = ['0', '1', 'A', 'X', 'Z', '$', '&', '?', 'E', 'K', '3', '7', 'M', 'W', '<', '>', '/', '|', '{', '}'];

export const GLYPHS = [...RAMP, '|', '/', '\\'];
for (const c of SCRAMBLE) if (!GLYPHS.includes(c)) GLYPHS.push(c);

export const RAMP_LEN = RAMP.length;
export const IDX_V = RAMP.length; // '|'
export const IDX_UP = RAMP.length + 1; // '/'
export const IDX_DOWN = RAMP.length + 2; // '\'
export const IDX_H = RAMP.indexOf('-');
export const SCRAMBLE_COUNT = GLYPHS.length;

export const TILE_W = 48;
export const TILE_H = 80;
const ATLAS_COLS = 8;
// Part of each tile that is actually mapped onto a cell (trims empty margin).
export const TILE_INSET_X = 4;
export const TILE_INSET_Y = 4;

export function buildAtlas() {
  const rows = Math.ceil(GLYPHS.length / ATLAS_COLS);
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_COLS * TILE_W;
  canvas.height = rows * TILE_H;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '700 62px ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", "Courier New", monospace';
  GLYPHS.forEach((ch, i) => {
    const tx = (i % ATLAS_COLS) * TILE_W;
    const ty = Math.floor(i / ATLAS_COLS) * TILE_H;
    ctx.save();
    // Stretch the glyph vertically so it fills a tall cell.
    ctx.setTransform(1, 0, 0, 1.38, tx + TILE_W / 2, ty);
    ctx.fillText(ch, 0, 50);
    ctx.restore();
  });
  return { canvas, cols: ATLAS_COLS, rows, tileW: TILE_W, tileH: TILE_H };
}
