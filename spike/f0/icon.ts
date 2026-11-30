/**
 * The app's icon, drawn on a 256 px canvas: a slate tile with a globe and its meridian.
 * Claude uses it as drawn, so the tile brings its own rounded corners and margin.
 */
export function drawIcon(size = 256): string {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) return "";
  const s = size / 256;
  g.scale(s, s);

  // Tile.
  const tile = new Path2D();
  tile.roundRect(20, 20, 216, 216, 48);
  const ground = g.createLinearGradient(0, 20, 0, 236);
  ground.addColorStop(0, "#232a35");
  ground.addColorStop(1, "#141920");
  g.fillStyle = ground;
  g.fill(tile);
  g.strokeStyle = "rgba(255,255,255,0.08)";
  g.lineWidth = 2;
  g.stroke(tile);

  // Globe: outline, equator, and the meridian in the accent.
  g.lineCap = "round";
  g.strokeStyle = "#5d6b7d";
  g.lineWidth = 7;
  g.beginPath();
  g.arc(128, 128, 70, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 5;
  g.beginPath();
  g.ellipse(128, 128, 70, 22, 0, 0, Math.PI * 2);
  g.stroke();
  g.strokeStyle = "#7cc4e8";
  g.lineWidth = 9;
  g.beginPath();
  g.ellipse(128, 128, 28, 70, 0, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = "#7cc4e8";
  g.beginPath();
  g.arc(128 + 28, 128, 9, 0, Math.PI * 2);
  g.fill();
  return canvas.toDataURL("image/png");
}
