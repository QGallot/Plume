"use strict";
/* ---------- Sélection ---------- */
// sel : image de la taille du dessin, opaque là où l'on a le droit de modifier (null = partout)
let sel = null, selBoite = null, voile = null, selT = null;

// Rectangle qui entoure les pixels sélectionnés, null s'il n'y en a aucun
function boiteDe(c) {
  const { width: l, height: h } = c, d = new Uint32Array(ctx2d(c).getImageData(0, 0, l, h).data.buffer);
  let x1 = l, y1 = h, x2 = 0, y2 = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < l; x++, i++) {
    if (!d[i]) continue;
    if (x < x1) x1 = x; if (x >= x2) x2 = x + 1; if (y < y1) y1 = y; y2 = y + 1;
  }
  return x2 ? { x1, y1, x2, y2 } : null;
}
function definirSelection(masque) {
  selBoite = masque && boiteDe(masque);
  // une sélection vide (tracée hors de la feuille) bloquerait tous les outils
  if (masque && !selBoite) { masque = null; dire("Rien de sélectionné : trace la sélection sur la feuille."); }
  sel = masque; voile = null;
  if (sel) {
    voile = creer(D.l, D.h);
    const x = ctx2d(voile);
    x.fillStyle = "#1d1a2e"; x.fillRect(0, 0, D.l, D.h);
    x.globalCompositeOperation = "destination-out"; x.drawImage(sel, 0, 0);
  }
  if (E.outil === "deplacer") preparerDeplacement();
  majBarre(); rendre();
}
function oublierSelection() { sel = selBoite = voile = selT = null; }
// Vrai si le rectangle ne touche pas la sélection : rien n'y changera
const horsSelection = r => !!selBoite && (r.x2 <= selBoite.x1 || r.x1 >= selBoite.x2 || r.y2 <= selBoite.y1 || r.y1 >= selBoite.y2);
// Ne garde d'une image que la partie sélectionnée
function limiter(image) {
  if (!sel) return image;
  if (!selT || selT.width !== D.l || selT.height !== D.h) selT = creer(D.l, D.h);
  const x = ctx2d(selT);
  x.globalCompositeOperation = "copy"; x.drawImage(image, 0, 0);
  x.globalCompositeOperation = "destination-in"; x.drawImage(sel, 0, 0);
  x.globalCompositeOperation = "source-over";
  return selT;
}
function selectionnerContour(points, rectangle) {
  const m = creer(D.l, D.h), x = ctx2d(m), a = points[0], b = points[points.length - 1];
  if (rectangle) {
    if (Math.abs(b.x - a.x) < 4 || Math.abs(b.y - a.y) < 4) return definirSelection(null);
    x.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  } else {
    if (points.length < 3) return definirSelection(null);
    x.beginPath(); points.forEach((p, i) => i ? x.lineTo(p.x, p.y) : x.moveTo(p.x, p.y)); x.closePath(); x.fill();
  }
  definirSelection(m);
}
function baguette(p) {
  const z = zoneDeCouleur(p);
  if (z) definirSelection(z.masque);
}
function inverserSelection() {
  if (!sel) return;
  const m = creer(D.l, D.h), x = ctx2d(m);
  x.fillRect(0, 0, D.l, D.h);
  x.globalCompositeOperation = "destination-out"; x.drawImage(sel, 0, 0);
  definirSelection(m);
}
// Dessiné par-dessus la feuille : zone non sélectionnée assombrie et contour en cours de tracé
function dessinerAides(c) {
  if (voile) { c.globalAlpha = .38; c.drawImage(voile, 0, 0); c.globalAlpha = 1; }
  if (!glisse || !glisse.pts) return;
  const pts = glisse.pts, a = pts[0], b = pts[pts.length - 1];
  c.lineWidth = 2 / vue.z; c.strokeStyle = "#7c3aed"; c.setLineDash([10 / vue.z, 6 / vue.z]);
  c.beginPath();
  if (E.lasso === "rectangle") c.rect(a.x, a.y, b.x - a.x, b.y - a.y);
  else pts.forEach((p, i) => i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y));
  c.stroke(); c.setLineDash([]);
}

/* ---------- Doigt (étaler) et flou ---------- */
const estRetouche = o => o === "doigt" || o === "flou";

function commencerRetouche(p) {
  const d = Math.max(8, Math.round(E.tailles[E.outil]));
  geste = {
    type: "retouche", outil: E.outil, d, force: E.opacite / 100, avant: copie(cal().c), calque: cal(),
    tampon: creer(d * 2, d * 2), dernier: p, rect: { x1: 1e9, y1: 1e9, x2: -1e9, y2: -1e9 },
  };
  if (E.outil === "flou") flouter(p);
}
function flouter(p) {
  const g = geste, d = g.d, t = ctx2d(g.tampon), c = ctx2d(g.calque.c);
  t.clearRect(0, 0, d * 2, d * 2);
  t.filter = `blur(${Math.max(1, d * .12 * g.force)}px)`;
  t.drawImage(g.calque.c, p.x - d, p.y - d, d * 2, d * 2, 0, 0, d * 2, d * 2);
  t.filter = "none";
  c.save();
  c.beginPath(); c.arc(p.x, p.y, d / 2, 0, 7); c.clip();
  c.globalCompositeOperation = g.calque.alpha ? "source-atop" : "copy";
  c.drawImage(g.tampon, p.x - d, p.y - d);
  c.restore();
  etendre(p.x, p.y, d);
}
function etaler(de, vers) {
  const g = geste, d = g.d, t = ctx2d(g.tampon), c = ctx2d(g.calque.c);
  t.clearRect(0, 0, d * 2, d * 2);
  t.globalCompositeOperation = "source-over";
  t.drawImage(g.calque.c, de.x - d / 2, de.y - d / 2, d, d, 0, 0, d, d);
  t.globalCompositeOperation = "destination-in";
  t.drawImage(pointe("molle", "#000000"), 0, 0, d, d);
  c.save();
  c.globalAlpha = .35 + .6 * g.force;
  if (g.calque.alpha) c.globalCompositeOperation = "source-atop";
  c.drawImage(g.tampon, 0, 0, d, d, vers.x - d / 2, vers.y - d / 2, d, d);
  c.restore();
  etendre(vers.x, vers.y, d);
}
function continuerRetouche(p) {
  const g = geste, a = g.dernier, dist = Math.hypot(p.x - a.x, p.y - a.y);
  const pas = g.outil === "doigt" ? Math.max(1, g.d * .08) : Math.max(2, g.d * .2);
  if (dist < pas) return;
  let avant = a;
  for (let s = pas; s <= dist; s += pas) {
    const q = { x: a.x + (p.x - a.x) * s / dist, y: a.y + (p.y - a.y) * s / dist };
    g.outil === "doigt" ? etaler(avant, q) : flouter(q);
    avant = q;
  }
  g.dernier = avant;
  rendre();
}
// Rien ne change hors de la sélection : dehors l'image d'avant, dedans la nouvelle
function borner(c, avant, nouveau) {
  const dedans = limiter(nouveau);
  c.save();
  c.globalCompositeOperation = "copy"; c.drawImage(avant, 0, 0);
  c.globalCompositeOperation = "destination-out"; c.drawImage(sel, 0, 0);
  c.globalCompositeOperation = "lighter"; c.drawImage(dedans, 0, 0);
  c.restore();
}
function apercuRetouche() {
  borner(tmpX, geste.avant, geste.calque.c);
  return tmp;
}
function finirRetouche() {
  const g = geste, k = g.calque, c = ctx2d(k.c);
  geste = null;
  if (sel) borner(c, g.avant, k.c);
  const x = Math.max(0, Math.floor(g.rect.x1)), y = Math.max(0, Math.floor(g.rect.y1));
  const l = Math.min(D.l, Math.ceil(g.rect.x2)) - x, h = Math.min(D.h, Math.ceil(g.rect.y2)) - y;
  if (l > 0 && h > 0 && !horsSelection(g.rect)) {
    const avant = ctx2d(g.avant).getImageData(x, y, l, h), apres = c.getImageData(x, y, l, h);
    memoriser({ octets: l * h * 8, defaire: () => c.putImageData(avant, x, y), refaire: () => c.putImageData(apres, x, y) });
  }
  majCalques(); rendre();
}
function abandonnerRetouche() {
  const c = ctx2d(geste.calque.c);
  c.save(); c.globalCompositeOperation = "copy"; c.drawImage(geste.avant, 0, 0); c.restore();
}

/* ---------- Règle ---------- */
function suivreRegle(p) {
  const a = geste.debut;
  if (E.regle === "droite") {
    const dist = Math.hypot(p.x - a.x, p.y - a.y);
    if (geste.angle === undefined) {
      if (dist < 12) return { ...a, pression: p.pression };
      geste.angle = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / (Math.PI / 4)) * Math.PI / 4;
    }
    const c = Math.cos(geste.angle), s = Math.sin(geste.angle), t = (p.x - a.x) * c + (p.y - a.y) * s;
    return { x: a.x + c * t, y: a.y + s * t, pression: p.pression };
  }
  const cx = D.l / 2, cy = D.h / 2, r = Math.hypot(a.x - cx, a.y - cy), t = Math.atan2(p.y - cy, p.x - cx);
  return { x: cx + r * Math.cos(t), y: cy + r * Math.sin(t), pression: p.pression };
}
const REGLES = { aucune: "Règle : non", droite: "Règle : droite", cercle: "Règle : cercle" };

/* ---------- Filtres ---------- */
const FILTRES = [
  ["Noir et blanc", "grayscale(1)"], ["Sépia", "sepia(1)"], ["Plus clair", "brightness(1.2)"],
  ["Plus sombre", "brightness(0.8)"], ["Plus de contraste", "contrast(1.35)"], ["Couleurs vives", "saturate(1.8)"],
  ["Couleurs inversées", "invert(1)"], ["Autres teintes", "hue-rotate(90deg)"], ["Flou", "blur(8px)"], ["Gros pixels", null],
];
function prolonger(c, m) {
  const { width: l, height: h } = c, g = creer(l + 2 * m, h + 2 * m), x = ctx2d(g);
  const bandes = n => [[0, 1, 0, m], [0, n, m, n], [n - 1, 1, m + n, m]];
  for (const [sx, sl, dx, dl] of bandes(l)) for (const [sy, sh, dy, dh] of bandes(h)) x.drawImage(c, sx, sy, sl, sh, dx, dy, dl, dh);
  return g;
}
function filtrer(filtre) {
  terminerGeste(); validerDeplacement();
  const k = cal();
  if (!k.visible) return dire("Ce calque est masqué.");
  const r = creer(D.l, D.h), x = ctx2d(r);
  const flou = filtre && filtre.startsWith("blur");
  if (flou) {   // bords prolongés : sinon le tour de la feuille devient transparent
    x.filter = filtre; x.drawImage(prolonger(k.c, 24), -24, -24); x.filter = "none";
  } else if (filtre) { x.filter = filtre; x.drawImage(k.c, 0, 0); x.filter = "none"; }
  else {
    const petit = creer(Math.ceil(D.l / 18), Math.ceil(D.h / 18));
    ctx2d(petit).drawImage(k.c, 0, 0, petit.width, petit.height);
    x.imageSmoothingEnabled = false; x.drawImage(petit, 0, 0, D.l, D.h);
  }
  modifierPixels(k, { x1: 0, y1: 0, x2: D.l, y2: D.h }, c => {
    // transparence verrouillée : le flou et les gros pixels ne doivent pas déborder du dessin
    if (k.alpha && (flou || !filtre)) {
      c.globalCompositeOperation = "source-atop"; c.drawImage(limiter(r), 0, 0);
    } else if (sel) {
      const dedans = limiter(r);
      c.globalCompositeOperation = "destination-out"; c.drawImage(sel, 0, 0);
      c.globalCompositeOperation = "lighter"; c.drawImage(dedans, 0, 0);
    } else { c.globalCompositeOperation = "copy"; c.drawImage(r, 0, 0); }
  });
  if (E.outil === "deplacer") preparerDeplacement();
  majCalques(); rendre();
}
FILTRES.forEach(([nom, f]) => {
  const b = document.createElement("button");
  b.textContent = nom; b.onclick = () => filtrer(f);
  $("#listeFiltres").append(b);
});
$("#btnFiltres").onclick = () => basculer("#panFiltres");

/* ---------- Boutons − et + des curseurs ---------- */
document.querySelectorAll("[data-pas]").forEach(b => b.onclick = () => {
  const i = $(b.dataset.curseur), sortie = i.parentElement.querySelector("output"), avant = sortie.textContent;
  // sur les petites tailles, un cran du curseur ne change pas le nombre : on continue jusqu'à ce qu'il bouge
  do {
    const v = i.value;
    i.value = +v + +b.dataset.pas;
    if (i.value === v) break;
    i.dispatchEvent(new Event("input"));
  } while (sortie.textContent === avant);
});
