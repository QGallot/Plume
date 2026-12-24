"use strict";
const $ = s => document.querySelector(s);
// Si la tablette reprend la mémoire des images, les calques deviennent vides : on ne les enregistre
// surtout pas, on recharge la dernière version gardée.
let imagesPerdues = false;
function perteImages() {
  imagesPerdues = true;
  if (!document.hidden) location.reload();
}
const creer = (l, h) => {
  const c = document.createElement("canvas"); c.width = l; c.height = h;
  c.addEventListener("contextlost", perteImages);
  return c;
};
const ctx2d = c => c.getContext("2d");

/* ---------- Stockage (IndexedDB) ---------- */
let base;
const ouvrirBase = () => new Promise((ok, ko) => {
  const r = indexedDB.open("plume", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("fiches", { keyPath: "id" });
    r.result.createObjectStore("dessins", { keyPath: "id" });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
});
const transaction = (magasins, mode, action) => new Promise((ok, ko) => {
  const t = base.transaction(magasins, mode);
  const r = action(t);
  t.oncomplete = () => ok(r && r.result);
  t.onerror = t.onabort = () => ko(t.error);
});
const lire = (m, id) => transaction([m], "readonly", t => t.objectStore(m).get(id));
const tout = m => transaction([m], "readonly", t => t.objectStore(m).getAll());

/* ---------- Pinceaux ---------- */
const PINCEAUX = {
  crayon:   { nom: "Crayon",      pointe: "grain",  esp: .12, flux: .7,  taille: 6,   pTaille: .4, pFlux: .8 },
  stylo:    { nom: "Stylo encre", pointe: "dure",   esp: .06, flux: 1,   taille: 8,   pTaille: .85, pFlux: 0 },
  feutre:   { nom: "Feutre",      pointe: "dure",   esp: .07, flux: 1,   taille: 18,  pTaille: .15, pFlux: 0 },
  pinceau:  { nom: "Pinceau doux", pointe: "molle", esp: .08, flux: .45, taille: 40,  pTaille: .6, pFlux: .4 },
  aero:     { nom: "Aérographe",  pointe: "nuage",  esp: .1,  flux: .09, taille: 140, pTaille: .2, pFlux: .8 },
  marqueur: { nom: "Surligneur",  pointe: "carree", esp: .06, flux: 1,   taille: 36,  pTaille: 0,  pFlux: 0, plafond: .45 },
  craie:    { nom: "Craie",       pointe: "craie",  esp: .18, flux: .85, taille: 34,  pTaille: .3, pFlux: .5 },
  neon:     { nom: "Néon",        pointe: "neon",   esp: .08, flux: .35, taille: 34,  pTaille: .5, pFlux: 0 },
  spray:    { nom: "Paillettes",  pointe: "spray",  esp: .45, flux: 1,   taille: 90,  pTaille: .3, pFlux: 0, tourne: true },
};
const cachePointes = new Map();
function pointe(type, couleur) {
  const cle = type + couleur;
  if (cachePointes.has(cle)) return cachePointes.get(cle);
  const T = 128, m = T / 2, c = creer(T, T), x = ctx2d(c);
  x.fillStyle = couleur;
  const disque = r => { x.beginPath(); x.arc(m, m, r, 0, 7); x.fill(); };
  const degrade = arrets => {
    const g = x.createRadialGradient(m, m, 0, m, m, m);
    arrets.forEach(([p, col]) => g.addColorStop(p, col));
    x.fillStyle = g; disque(m);
  };
  if (type === "dure") disque(m - 1);
  else if (type === "carree") x.fillRect(16, 16, T - 32, T - 32);
  else if (type === "molle") degrade([[0, couleur], [.4, couleur + "cc"], [1, couleur + "00"]]);
  else if (type === "nuage") degrade([[0, couleur], [.5, couleur + "55"], [1, couleur + "00"]]);
  else if (type === "neon") degrade([[0, "#ffffff"], [.18, "#ffffff"], [.34, couleur], [.6, couleur + "55"], [1, couleur + "00"]]);
  else {
    // grain, craie, spray : points aléatoires dans le disque
    const n = type === "grain" ? 900 : type === "craie" ? 420 : 28;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 7, r = Math.sqrt(Math.random()) * (m - 6);
      x.globalAlpha = type === "spray" ? 1 : .3 + Math.random() * .7;
      const t = type === "grain" ? 3 : type === "craie" ? 6 : 2 + Math.random() * 4;
      x.beginPath(); x.arc(m + Math.cos(a) * r, m + Math.sin(a) * r, t, 0, 7); x.fill();
    }
  }
  if (cachePointes.size > 120) cachePointes.clear();
  cachePointes.set(cle, c);
  return c;
}

/* ---------- État ---------- */
const E = {
  outil: "pinceau", pinceau: "crayon", couleur: "#2b2d42",
  tailles: {}, opacite: 100, stabilise: 35,
  forme: "ligne", formePleine: false, tolerance: 32, refTous: true,
  symetrie: "aucune", doigtDessine: true, styletVu: false, lasso: "libre", regle: "aucune",
};
Object.entries(PINCEAUX).forEach(([k, p]) => E.tailles[k] = p.taille);
E.tailles.gomme = 40; E.tailles.forme = 8; E.tailles.texte = 90; E.tailles.doigt = 50; E.tailles.flou = 70;

let D = null;               // dessin ouvert : { id, nom, l, h, fond, calques, actif }
let annules = [], refaits = [];
const vue = { x: 0, y: 0, z: 1, r: 0, miroir: false };
const vueC = $("#vue"), vx = ctx2d(vueC);
let trait, traitX, tmp, tmpX, comp, compX;   // surfaces de travail à la taille du dessin

const cal = () => D.calques[D.actif];
const nouveauCalque = nom => ({ nom, c: creer(D.l, D.h), visible: true, opacite: 1, mode: "source-over", alpha: false, ecrete: false });

/* ---------- Affichage ---------- */
let demande = false, aComposer = true, masque;
// rendre : le dessin a changé ; rafraichir : seule la vue a bougé
function rendre() { aComposer = true; if (D) majHistorique(); rafraichir(); }
function rafraichir() { if (!demande) { demande = true; requestAnimationFrame(peindre); } }
function composerSiBesoin() { if (aComposer) { composer(compX); aComposer = false; } }
// Image limitée aux pixels du calque de support (écrêtage), dans une surface réutilisée
function ecreter(image, support) {
  const x = ctx2d(masque);
  x.globalCompositeOperation = "copy"; x.drawImage(image, 0, 0);
  x.globalCompositeOperation = "destination-in"; x.drawImage(support, 0, 0);
  x.globalCompositeOperation = "source-over";
  return masque;
}

// Calque actif avec le trait ou la transformation en cours
function apercuActif(k) {
  tmpX.globalCompositeOperation = "source-over"; tmpX.globalAlpha = 1;
  tmpX.clearRect(0, 0, D.l, D.h);
  if (deplace) {
    dessinerDeplace(tmpX);
  } else {
    tmpX.drawImage(k.c, 0, 0);
    tmpX.globalCompositeOperation = modeTrait(k);
    tmpX.globalAlpha = geste.opacite;
    tmpX.drawImage(limiter(trait), 0, 0);
  }
  tmpX.globalCompositeOperation = "source-over"; tmpX.globalAlpha = 1;
  return tmp;
}
const modeTrait = k => geste.gomme ? "destination-out" : k.alpha ? "source-atop" : "source-over";

function composer(cible) {
  cible.globalCompositeOperation = "source-over"; cible.globalAlpha = 1;
  cible.clearRect(0, 0, D.l, D.h);
  if (D.fond) { cible.fillStyle = D.fond; cible.fillRect(0, 0, D.l, D.h); }
  let support = null;  // calque qui sert de masque aux calques écrêtés
  D.calques.forEach((k, i) => {
    let source = k.c;
    if (i === D.actif) {
      if (geste && geste.type === "retouche") { if (sel) source = apercuRetouche(); }
      else if (geste || deplace) source = apercuActif(k);
    }
    let image = source;
    if (!k.ecrete) support = { k, image: source };
    else if (support) {
      if (!support.k.visible) return;
      image = ecreter(source, support.image);
    }
    if (!k.visible) return;
    cible.globalAlpha = k.opacite;
    cible.globalCompositeOperation = k.mode;
    cible.drawImage(image, 0, 0);
  });
  cible.globalCompositeOperation = "source-over"; cible.globalAlpha = 1;
}
function copie(c) { const n = creer(c.width, c.height); ctx2d(n).drawImage(c, 0, 0); return n; }

function matrice() {
  const m = new DOMMatrix().translate(vue.x, vue.y).rotate(vue.r * 180 / Math.PI).scale(vue.z * (vue.miroir ? -1 : 1), vue.z);
  return m.translate(-D.l / 2, -D.h / 2);
}
function peindre() {
  demande = false;
  if (!D) return;
  composerSiBesoin();
  vx.setTransform(1, 0, 0, 1, 0, 0);
  vx.clearRect(0, 0, vueC.width, vueC.height);
  const d = devicePixelRatio, m = new DOMMatrix().scale(d).multiply(matrice());
  vx.setTransform(m);
  if (!D.fond) { vx.fillStyle = damier; vx.fillRect(0, 0, D.l, D.h); }
  vx.imageSmoothingEnabled = vue.z < 3;
  vx.drawImage(comp, 0, 0);
  dessinerAides(vx);
  if (E.symetrie !== "aucune") {
    vx.strokeStyle = "#7c5cff99"; vx.lineWidth = 2 / vue.z; vx.setLineDash([12 / vue.z, 8 / vue.z]);
    vx.beginPath();
    const cx = D.l / 2, cy = D.h / 2, R = Math.hypot(D.l, D.h) / 2;
    if (E.symetrie === "rosace") for (let i = 0; i < 6; i++) { vx.moveTo(cx, cy); vx.lineTo(cx + Math.cos(i * Math.PI / 3) * R, cy + Math.sin(i * Math.PI / 3) * R); }
    if (E.symetrie === "verticale" || E.symetrie === "quatre") { vx.moveTo(cx, 0); vx.lineTo(cx, D.h); }
    if (E.symetrie === "horizontale" || E.symetrie === "quatre") { vx.moveTo(0, cy); vx.lineTo(D.l, cy); }
    vx.stroke(); vx.setLineDash([]);
  }
}
const damier = (() => {
  const c = creer(32, 32), x = ctx2d(c);
  x.fillStyle = "#fff"; x.fillRect(0, 0, 32, 32);
  x.fillStyle = "#d9d9e3"; x.fillRect(0, 0, 16, 16); x.fillRect(16, 16, 16, 16);
  return vx.createPattern(c, "repeat");
})();

let tailleScene = null;
function centrer() {
  if (!D) return;
  const r = vueC.getBoundingClientRect();
  if (!r.width) return;
  tailleScene = { l: r.width, h: r.height };
  Object.assign(vue, { x: r.width / 2, y: r.height / 2, r: 0, z: Math.min(r.width / D.l, r.height / D.h) * .94 });
  rafraichir();
}
new ResizeObserver(() => {
  const r = vueC.getBoundingClientRect();
  if (!r.width) return;
  vueC.width = Math.round(r.width * devicePixelRatio);
  vueC.height = Math.round(r.height * devicePixelRatio);
  if (!D) return;
  const a = tailleScene;
  if (!a || Math.abs(r.width - a.l) > a.l * .15) return centrer();
  vue.x += (r.width - a.l) / 2; vue.y += (r.height - a.h) / 2;
  tailleScene = { l: r.width, h: r.height };
  rafraichir();
}).observe($("#scene"));

/* ---------- Historique ---------- */
let memoireMax = 220e6;
const poids = a => a.octets || 0;
function memoriser(action) {
  annules.push(action); refaits = [];
  let total = annules.reduce((s, a) => s + poids(a), 0);
  while (annules.length > 1 && (total > memoireMax || annules.length > 50)) total -= poids(annules.shift());
  majHistorique(); sauverBientot();
}
// Modification des pixels d'un calque dans un rectangle
function modifierPixels(k, rect, dessin) {
  const x = Math.max(0, Math.floor(rect.x1)), y = Math.max(0, Math.floor(rect.y1));
  const l = Math.min(D.l, Math.ceil(rect.x2)) - x, h = Math.min(D.h, Math.ceil(rect.y2)) - y;
  if (l <= 0 || h <= 0 || horsSelection(rect)) return;
  const c = ctx2d(k.c), avant = c.getImageData(x, y, l, h);
  c.save(); dessin(c); c.restore();
  const apres = c.getImageData(x, y, l, h);
  memoriser({ octets: l * h * 8, defaire: () => c.putImageData(avant, x, y), refaire: () => c.putImageData(apres, x, y) });
}
// Modification de la liste des calques (ajout, suppression, fusion, ordre)
function modifierPile(action) {
  terminerGeste();
  const avant = { liste: [...D.calques], actif: D.actif };
  action();
  const apres = { liste: [...D.calques], actif: D.actif };
  const poser = s => { D.calques = [...s.liste]; D.actif = s.actif; };
  memoriser({ octets: D.l * D.h * 4, defaire: () => poser(avant), refaire: () => poser(apres) });
  majCalques(); rendre();
}
const deplaceModifie = () => !!deplace && !!(deplace.x || deplace.y || deplace.angle || deplace.echelle !== 1 || deplace.miroir !== 1);
function annuler() {
  if (geste) return;
  if (deplaceModifie()) return preparerDeplacement();   // annule le déplacement non validé
  const a = annules.pop(); if (!a) return;
  a.defaire(); refaits.push(a); apresHistorique();
}
function refaire() {
  if (geste || deplaceModifie()) return;
  const a = refaits.pop(); if (!a) return;
  a.refaire(); annules.push(a); apresHistorique();
}
function apresHistorique() { majHistorique(); majCalques(); rendre(); sauverBientot(); }
function majHistorique() { $("#btnAnnuler").disabled = !annules.length && !deplaceModifie(); $("#btnRefaire").disabled = !refaits.length; }

/* ---------- Trait ---------- */
let geste = null, deplace = null;

function symetriques(p) {
  const cx = D.l / 2, cy = D.h / 2, s = E.symetrie;
  if (s === "verticale") return [p, { x: 2 * cx - p.x, y: p.y }];
  if (s === "horizontale") return [p, { x: p.x, y: 2 * cy - p.y }];
  if (s === "quatre") return [p, { x: 2 * cx - p.x, y: p.y }, { x: p.x, y: 2 * cy - p.y }, { x: 2 * cx - p.x, y: 2 * cy - p.y }];
  if (s === "rosace") return Array.from({ length: 6 }, (_, i) => {
    const a = i * Math.PI / 3, c = Math.cos(a), n = Math.sin(a), dx = p.x - cx, dy = p.y - cy;
    return { x: cx + dx * c - dy * n, y: cy + dx * n + dy * c };
  });
  return [p];
}
function etendre(x, y, r) {
  const q = geste.rect;
  q.x1 = Math.min(q.x1, x - r); q.y1 = Math.min(q.y1, y - r);
  q.x2 = Math.max(q.x2, x + r); q.y2 = Math.max(q.y2, y + r);
}
function tampon(p) {
  const P = geste.p, pr = p.pression;
  const taille = Math.max(.8, geste.taille * (1 - P.pTaille + P.pTaille * pr));
  traitX.globalAlpha = P.flux * (1 - P.pFlux + P.pFlux * pr);
  const img = pointe(P.pointe, geste.couleur);
  for (const q of symetriques(p)) {
    if (P.tourne) {
      traitX.save(); traitX.translate(q.x, q.y); traitX.rotate(Math.random() * 7);
      traitX.drawImage(img, -taille / 2, -taille / 2, taille, taille); traitX.restore();
    } else traitX.drawImage(img, q.x - taille / 2, q.y - taille / 2, taille, taille);
    etendre(q.x, q.y, taille * .75);
  }
}
// Tampons régulièrement espacés entre le dernier point et le nouveau
function tracerVers(p) {
  const a = geste.dernier, dist = Math.hypot(p.x - a.x, p.y - a.y);
  const pas = Math.max(.6, geste.taille * geste.p.esp * (.5 + .5 * p.pression));
  let d = pas - geste.reste;
  for (; d <= dist; d += pas) {
    const t = d / dist;
    tampon({ x: a.x + (p.x - a.x) * t, y: a.y + (p.y - a.y) * t, pression: a.pression + (p.pression - a.pression) * t });
  }
  geste.reste = dist - (d - pas);
  geste.dernier = p;
}
function commencerTrait(p) {
  const gomme = E.outil === "gomme";
  if (!cal().visible) return dire("Ce calque est masqué : touche l'œil pour l'afficher.");
  if (estRetouche(E.outil)) return commencerRetouche(p);
  if (gomme && cal().alpha) return dire("Transparence verrouillée : décoche-la dans « Calques » pour gommer.");
  const P = gomme ? { pointe: "dure", esp: .08, flux: 1, pTaille: .4, pFlux: 0 } : PINCEAUX[E.pinceau];
  geste = {
    type: E.outil === "forme" ? "forme" : "trait", gomme,
    p: E.outil === "forme" ? PINCEAUX.feutre : P,
    taille: E.tailles[E.outil === "pinceau" ? E.pinceau : E.outil],
    couleur: gomme ? "#000000" : E.couleur,
    opacite: E.opacite / 100 * (gomme || E.outil === "forme" ? 1 : P.plafond || 1),
    rect: { x1: 1e9, y1: 1e9, x2: -1e9, y2: -1e9 },
    debut: p, lisse: p, dernier: p, reste: 0,
  };
  if (geste.type === "trait") tampon(p);
  rendre();
}
function continuerTrait(p) {
  if (geste.type === "forme") return dessinerForme(p);
  if (geste.type === "retouche") return continuerRetouche(p);
  const regle = E.outil === "pinceau" && E.regle !== "aucune";
  if (regle) p = suivreRegle(p);
  const k = regle ? 1 : 1 - E.stabilise / 100 * .9, l = geste.lisse;
  geste.lisse = { x: l.x + (p.x - l.x) * k, y: l.y + (p.y - l.y) * k, pression: l.pression + (p.pression - l.pression) * .5 };
  geste.brut = p;
  tracerVers(geste.lisse);
  rendre();
}
function finirTrait() {
  if (geste.type === "retouche") return finirRetouche();
  const g = geste;
  if (g.brut) tracerVers({ ...g.brut, pression: g.lisse.pression });
  const k = cal();
  modifierPixels(k, g.rect, c => {
    c.globalAlpha = g.opacite;
    c.globalCompositeOperation = modeTrait(k);
    c.drawImage(limiter(trait), 0, 0);
  });
  if (!g.gomme) ajouterRecente(g.couleur);
  abandonnerTrait(); majCalques();
}
function abandonnerTrait() {
  if (geste && geste.type === "retouche") abandonnerRetouche();
  geste = null;
  traitX.globalAlpha = 1; traitX.clearRect(0, 0, D.l, D.h);
  rendre();
}

function terminerGeste() {
  if (!geste) return;
  finirTrait();
  dessinateur = null;
}

/* ---------- Formes ---------- */
function dessinerForme(p) {
  const a = geste.debut, g = geste;
  traitX.clearRect(0, 0, D.l, D.h);
  g.rect = { x1: 1e9, y1: 1e9, x2: -1e9, y2: -1e9 };
  traitX.globalAlpha = 1;
  traitX.strokeStyle = traitX.fillStyle = g.couleur;
  traitX.lineWidth = g.taille; traitX.lineCap = traitX.lineJoin = "round";
  let pts;
  if (E.forme === "ligne") pts = [a, p];
  else if (E.forme === "rectangle") pts = [a, { x: p.x, y: a.y }, p, { x: a.x, y: p.y }];
  else {
    const cx = (a.x + p.x) / 2, cy = (a.y + p.y) / 2, rx = (p.x - a.x) / 2, ry = (p.y - a.y) / 2;
    pts = Array.from({ length: 90 }, (_, i) => {
      const t = i / 90 * Math.PI * 2;
      if (E.forme === "ovale") return { x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) };
      // cœur : courbe paramétrique
      const hx = Math.pow(Math.sin(t), 3), hy = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17;
      return { x: cx + rx * hx, y: cy + ry * hy };
    });
  }
  const listes = pts.map(symetriques);
  for (let s = 0; s < listes[0].length; s++) {
    traitX.beginPath();
    listes.forEach((l, i) => { const q = l[s]; i ? traitX.lineTo(q.x, q.y) : traitX.moveTo(q.x, q.y); etendre(q.x, q.y, g.taille); });
    if (E.forme !== "ligne") traitX.closePath();
    if (E.formePleine && E.forme !== "ligne") traitX.fill(); else traitX.stroke();
  }
  rendre();
}

/* ---------- Remplissage ---------- */
function zoneDeCouleur(p) {
  const px = Math.floor(p.x), py = Math.floor(p.y), L = D.l, H = D.h;
  if (px < 0 || py < 0 || px >= L || py >= H) return;
  if (E.refTous) composer(compX);
  const src = (E.refTous ? compX : ctx2d(cal().c)).getImageData(0, 0, L, H).data;
  const o = (py * L + px) * 4, ref = [src[o], src[o + 1], src[o + 2], src[o + 3]];
  const tol = E.tolerance * 4;
  const proche = i => Math.abs(src[i * 4] - ref[0]) + Math.abs(src[i * 4 + 1] - ref[1]) + Math.abs(src[i * 4 + 2] - ref[2]) + Math.abs(src[i * 4 + 3] - ref[3]) <= tol;
  const marque = new Uint8Array(L * H), pile = [py * L + px];
  let x1 = px, x2 = px, y1 = py, y2 = py;
  while (pile.length) {
    let i = pile.pop();
    if (marque[i]) continue;
    const y = (i / L) | 0, debut = y * L, fin = debut + L - 1;
    while (i > debut && !marque[i - 1] && proche(i - 1)) i--;
    let haut = false, bas = false;
    for (; i <= fin && !marque[i] && proche(i); i++) {
      marque[i] = 1;
      const x = i - debut;
      if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y;
      if (y > 0) { const n = i - L, v = !marque[n] && proche(n); if (v && !haut) pile.push(n); haut = v; }
      if (y < H - 1) { const n = i + L, v = !marque[n] && proche(n); if (v && !bas) pile.push(n); bas = v; }
    }
  }
  // Élargi d'un pixel pour passer sous les contours lissés
  const masque = creer(L, H), mx = ctx2d(masque), img = mx.createImageData(L, H), d = img.data;
  const n = parseInt(E.couleur.slice(1), 16), r = n >> 16, v = (n >> 8) & 255, b = n & 255;
  const pose = i => { d[i * 4] = r; d[i * 4 + 1] = v; d[i * 4 + 2] = b; d[i * 4 + 3] = 255; };
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) {
    const i = y * L + x;
    if (!marque[i]) continue;
    pose(i);
    if (x > 0) pose(i - 1); if (x < L - 1) pose(i + 1); if (y > 0) pose(i - L); if (y < H - 1) pose(i + L);
  }
  mx.putImageData(img, 0, 0);
  return { masque, rect: { x1: x1 - 1, y1: y1 - 1, x2: x2 + 2, y2: y2 + 2 } };
}
function remplir(p) {
  const k = cal();
  if (!k.visible) return dire("Ce calque est masqué.");
  const z = zoneDeCouleur(p);
  if (!z) return;
  modifierPixels(k, z.rect, c => {
    c.globalAlpha = E.opacite / 100;
    c.globalCompositeOperation = k.alpha ? "source-atop" : "source-over";
    c.drawImage(limiter(z.masque), 0, 0);
  });
  ajouterRecente(E.couleur); majCalques(); rendre();
}

function pipette(p) {
  if (p.x < 0 || p.y < 0 || p.x >= D.l || p.y >= D.h) return;
  composerSiBesoin();
  const d = compX.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
  if (d[3]) choisirCouleur("#" + [d[0], d[1], d[2]].map(n => n.toString(16).padStart(2, "0")).join(""));
}

/* ---------- Texte ---------- */
function demander(titre, valeur = "") {
  return new Promise(ok => {
    const d = $("#dlgSaisie"), c = $("#saisieChamp");
    $("#saisieTitre").textContent = titre; c.value = valeur; d.returnValue = "non";
    d.onclose = () => ok(d.returnValue === "oui" ? c.value.trim() : null);
    d.showModal(); c.focus();
  });
}
async function ecrire(p) {
  if (!cal().visible) return dire("Ce calque est masqué : touche l'œil pour l'afficher.");
  const d = D, t = await demander("Quel texte écrire ?");
  if (!t || D !== d) return;
  const k = cal(), h = E.tailles.texte;
  const police = `bold ${h}px system-ui, sans-serif`;
  traitX.font = police;
  const l = traitX.measureText(t).width;
  const poserTexte = x => {
    x.font = police; x.textAlign = "center"; x.textBaseline = "middle";
    x.fillStyle = E.couleur; x.fillText(t, p.x, p.y);
  };
  modifierPixels(k, { x1: p.x - l / 2 - h, y1: p.y - h, x2: p.x + l / 2 + h, y2: p.y + h }, c => {
    c.globalAlpha = E.opacite / 100;
    if (k.alpha) c.globalCompositeOperation = "source-atop";
    if (!sel) return poserTexte(c);
    const image = creer(D.l, D.h);
    poserTexte(ctx2d(image));
    c.drawImage(limiter(image), 0, 0);
  });
  majCalques(); rendre();
}

/* ---------- Déplacer / redimensionner un calque ---------- */
function preparerDeplacement() {
  // on tourne et agrandit autour du milieu de la sélection, sinon du milieu de la feuille
  const b = sel && selBoite;
  deplace = { x: 0, y: 0, echelle: 1, angle: 0, miroir: 1,
    cx: b ? Math.round((b.x1 + b.x2) / 2) : D.l / 2, cy: b ? Math.round((b.y1 + b.y2) / 2) : D.h / 2 };
  rendre();
}
function dessinerDeplace(c, source = cal().c) {
  const d = deplace;
  c.save();
  if (sel) {   // le reste du calque ne bouge pas
    c.drawImage(source, 0, 0);
    c.globalCompositeOperation = "destination-out"; c.drawImage(sel, 0, 0);
    c.globalCompositeOperation = "source-over";
  }
  transformer(c, d);
  c.drawImage(limiter(source), -d.cx, -d.cy);
  c.restore();
}
function transformer(c, d) {
  c.translate(d.cx + d.x, d.cy + d.y);
  c.rotate(d.angle * Math.PI / 180);
  c.scale(d.echelle * d.miroir, d.echelle);
}
function validerDeplacement() {
  const d = deplace;
  if (!d) return;
  if (d.x || d.y || d.angle || d.echelle !== 1 || d.miroir !== 1) {
    modifierPixels(cal(), { x1: 0, y1: 0, x2: D.l, y2: D.h }, c => {
      const source = copie(cal().c);
      c.clearRect(0, 0, D.l, D.h);
      dessinerDeplace(c, source);
    });
    if (sel) {   // la sélection suit ce qui a été déplacé
      const m = creer(D.l, D.h), x = ctx2d(m), avant = sel, action = annules[annules.length - 1];
      transformer(x, d);
      x.drawImage(sel, -d.cx, -d.cy);
      deplace = null; definirSelection(m);
      // annuler ou refaire ramène aussi la sélection avec le dessin
      const apres = sel, { defaire, refaire } = action;
      action.octets += D.l * D.h * 4;
      action.defaire = () => { defaire(); if (sel === apres) definirSelection(avant); };
      action.refaire = () => { refaire(); if (sel === avant) definirSelection(apres); };
    }
  }
  deplace = null; majCalques(); rendre();
}

/* ---------- Gestes : doigt, stylet, souris ---------- */
const doigts = new Map();
let dessinateur = null, pincement = null, tape = null, glisse = null;

const ecran = e => { const r = vueC.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
function point(e) {
  const s = ecran(e), p = new DOMPoint(s.x, s.y).matrixTransform(matrice().inverse());
  return { x: p.x, y: p.y, pression: e.pointerType === "pen" ? Math.min(1, e.pressure * 1.3) : .8 };
}
function deuxDoigts() {
  const [a, b] = [...doigts.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(b.x - a.x, b.y - a.y), a: Math.atan2(b.y - a.y, b.x - a.x) };
}
vueC.addEventListener("pointerdown", e => {
  if (!D) return;
  e.preventDefault(); fermerPanneaux();
  if (E.outil === "deplacer" && !deplace) preparerDeplacement();
  try { vueC.setPointerCapture(e.pointerId); } catch {}
  if (e.pointerType === "pen" && !E.styletVu) {
    E.styletVu = true; E.doigtDessine = false; $("#doigtDessine").checked = false;
    dire("Stylet détecté : les doigts servent à déplacer la feuille.");
  }
  if (e.pointerType === "pen") {
    // le stylet passe avant les doigts et la paume déjà posés
    if (doigts.has(dessinateur)) { if (geste) abandonnerTrait(); dessinateur = null; }
    else { terminerGeste(); dessinateur = null; }   // fin de l'ancien contact jamais reçue
    doigts.clear(); glisse = pincement = tape = null;
  }
  if (e.pointerType === "touch") {
    if (dessinateur !== null && !doigts.has(dessinateur)) return;  // stylet en cours : paume ignorée
    if (e.isPrimary) {  // premier contact : on oublie un doigt dont la fin n'aurait pas été reçue
      if (doigts.has(dessinateur)) { terminerGeste(); dessinateur = null; }
      doigts.clear(); pincement = null;
    }
    const s = ecran(e);
    doigts.set(e.pointerId, { ...s, x0: s.x, y0: s.y });
    if (doigts.size === 1) tape = { t: performance.now(), n: 1, bouge: false };
    else if (tape) tape.n = Math.max(tape.n, doigts.size);
    if (doigts.size >= 2) {
      // deuxième doigt : le trait tout juste commencé est effacé, un trait déjà long est gardé
      if (geste) performance.now() - (tape ? tape.t : 0) > 600 ? finirTrait() : abandonnerTrait();
      dessinateur = null; glisse = null;
      pincement = deuxDoigts();
      return;
    }
    if (!E.doigtDessine && E.outil !== "deplacer") { glisse = { id: e.pointerId, ...ecran(e) }; return; }
  }
  if (e.button === 1) { glisse = { id: e.pointerId, ...ecran(e) }; return; }
  if (dessinateur !== null) return;
  dessinateur = e.pointerId;
  const p = point(e);
  if (E.outil === "deplacer") glisse = { id: e.pointerId, calque: true, ...p };
  else if (E.outil === "pipette") pipette(p);
  else if (E.outil === "lasso") glisse = { id: e.pointerId, pts: [p] };
  else if (E.outil === "remplir" || E.outil === "texte" || E.outil === "baguette") glisse = { id: e.pointerId, clic: true, ...ecran(e) };
  else commencerTrait(p);
});
vueC.addEventListener("pointermove", e => {
  if (!D) return;
  if (doigts.has(e.pointerId)) {
    const avant = doigts.get(e.pointerId), s = ecran(e);
    if (tape && Math.hypot(s.x - avant.x0, s.y - avant.y0) > 12) tape.bouge = true;
    doigts.set(e.pointerId, { ...s, x0: avant.x0, y0: avant.y0 });
    if (pincement && doigts.size >= 2) {
      const n = deuxDoigts(), f = n.d / (pincement.d || 1);
      if (deplace) {
        deplace.echelle = Math.min(8, Math.max(.05, deplace.echelle * f));
        deplace.angle += (n.a - pincement.a) * 180 / Math.PI;
      } else {
        const z = Math.min(20, Math.max(.05, vue.z * f)), k = z / vue.z, da = n.a - pincement.a;
        const dx = vue.x - pincement.x, dy = vue.y - pincement.y, c = Math.cos(da), si = Math.sin(da);
        vue.x = n.x + (dx * c - dy * si) * k; vue.y = n.y + (dx * si + dy * c) * k;
        vue.z = z; vue.r += da;
      }
      pincement = n; deplace ? rendre() : rafraichir();
      return;
    }
  }
  if (glisse && glisse.id === e.pointerId) {
    if (glisse.clic) return;
    if (glisse.pts) { glisse.pts.push(point(e)); return rafraichir(); }
    if (glisse.calque) {
      const p = point(e);
      if (!deplace) preparerDeplacement();
      deplace.x += p.x - glisse.x; deplace.y += p.y - glisse.y; glisse.x = p.x; glisse.y = p.y;
    } else {
      const s = ecran(e);
      vue.x += s.x - glisse.x; vue.y += s.y - glisse.y; glisse.x = s.x; glisse.y = s.y;
      return rafraichir();
    }
    return rendre();
  }
  if (e.pointerId !== dessinateur) return;
  if (E.outil === "pipette") return pipette(point(e));
  if (!geste) return;
  const liste = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  (liste.length && geste.type !== "forme" ? liste : [e]).forEach(ev => continuerTrait(point(ev)));
});
function lacher(e, annule) {
  if (!D) return;
  const etaitDoigt = doigts.delete(e.pointerId);
  if (glisse && glisse.id === e.pointerId) {
    if (glisse.pts) { const pts = glisse.pts; glisse = null; if (!annule) selectionnerContour(pts, E.lasso === "rectangle"); rafraichir(); }
    else if (glisse.clic && !annule) {
      const s = ecran(e);
      if (Math.hypot(s.x - glisse.x, s.y - glisse.y) < 20) ({ remplir, texte: ecrire, baguette })[E.outil](point(e));
    }
    glisse = null;
  }
  if (e.pointerId === dessinateur) {
    if (geste) annule ? abandonnerTrait() : finirTrait();
    dessinateur = null;
  }
  pincement = doigts.size < 2 ? null : deuxDoigts();
  if (annule) tape = null;
  if (etaitDoigt && !doigts.size && tape) {
    // tape à deux doigts : annuler, à trois : refaire
    if (!tape.bouge && performance.now() - tape.t < 300) { if (tape.n === 2) annuler(); if (tape.n === 3) refaire(); }
    tape = null;
  }
}
vueC.addEventListener("pointerup", e => lacher(e, false));
vueC.addEventListener("pointercancel", e => lacher(e, true));
vueC.addEventListener("contextmenu", e => e.preventDefault());
vueC.addEventListener("wheel", e => {
  e.preventDefault();
  const s = ecran(e), z = Math.min(20, Math.max(.05, vue.z * Math.exp(-e.deltaY / 400))), k = z / vue.z;
  vue.x = s.x + (vue.x - s.x) * k; vue.y = s.y + (vue.y - s.y) * k; vue.z = z; rafraichir();
}, { passive: false });
addEventListener("keydown", e => {
  if (!D || occupe || document.querySelector("dialog[open]")) return;
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "z") return;
  e.preventDefault(); e.shiftKey ? refaire() : annuler();
});

/* ---------- Barre du bas et outils ---------- */
const cleTaille = () => E.outil === "pinceau" ? E.pinceau : E.outil;
// curseur non linéaire : précis sur les petites tailles
const versTaille = v => Math.max(1, Math.round(Math.pow(v / 100, 2) * 300));
function majBarre() {
  const avecTaille = ["pinceau", "gomme", "forme", "texte", "doigt", "flou"].includes(E.outil);
  $("#taille").parentElement.hidden = !avecTaille;
  if (avecTaille) {
    const t = E.tailles[cleTaille()];
    $("#taille").value = Math.sqrt(t / 300) * 100; $("#tailleVal").textContent = t;
  }
  $("#opacite").parentElement.hidden = ["pipette", "deplacer", "lasso", "baguette"].includes(E.outil);
  $("#nomOpacite").textContent = estRetouche(E.outil) ? "Force" : "Opacité";
  $("#opacite").value = E.opacite; $("#opaciteVal").textContent = E.opacite + " %";
  $("#btnPinceaux").hidden = E.outil !== "pinceau";
  $("#btnPinceaux").textContent = "🖌️ " + PINCEAUX[E.pinceau].nom;
  const o = $("#options"); o.innerHTML = "";
  const bouton = (texte, actif, clic) => {
    const b = document.createElement("button");
    b.textContent = texte; if (actif) b.className = "actif";
    b.onclick = clic; o.append(b);
  };
  const curseur = (texte, max, cle) => {
    const l = document.createElement("label"), i = document.createElement("input");
    i.type = "range"; i.min = 0; i.max = max; i.value = E[cle];
    i.oninput = () => E[cle] = +i.value;
    l.append(texte, i); o.append(l);
  };
  if (E.outil === "pinceau") {
    curseur("Lissage", 95, "stabilise");
    bouton(REGLES[E.regle], E.regle !== "aucune", () => { const c = Object.keys(REGLES); E.regle = c[(c.indexOf(E.regle) + 1) % c.length]; majBarre(); });
  }
  if (E.outil === "lasso") [["libre", "Libre"], ["rectangle", "Rectangle"]].forEach(([k, n]) =>
    bouton(n, E.lasso === k, () => { E.lasso = k; majBarre(); }));
  if (E.outil === "baguette") {
    curseur("Tolérance", 120, "tolerance");
    bouton("Suivre tous les calques", E.refTous, () => { E.refTous = !E.refTous; majBarre(); });
  }
  if (sel) {
    // un déplacement en cours est validé d'abord, pour ne pas être perdu
    const surSelection = f => () => { terminerGeste(); validerDeplacement();f(); if (E.outil === "deplacer" && !deplace) preparerDeplacement(); };
    bouton("Inverser la sélection", false, surSelection(inverserSelection));
    bouton("Désélectionner", false, surSelection(() => definirSelection(null)));
  }
  if (E.outil === "forme") {
    [["ligne", "Ligne"], ["rectangle", "Rectangle"], ["ovale", "Ovale"], ["coeur", "Cœur"]].forEach(([k, n]) =>
      bouton(n, E.forme === k, () => { E.forme = k; majBarre(); }));
    bouton("Plein", E.formePleine, () => { E.formePleine = !E.formePleine; majBarre(); });
  }
  if (E.outil === "remplir") {
    curseur("Tolérance", 120, "tolerance");
    bouton("Suivre tous les calques", E.refTous, () => { E.refTous = !E.refTous; majBarre(); });
  }
  if (E.outil === "deplacer") {
    const regler = f => () => { if (!deplace) preparerDeplacement(); f(); rendre(); };
    bouton("−", false, regler(() => deplace.echelle /= 1.1));
    bouton("+", false, regler(() => deplace.echelle *= 1.1));
    bouton("↻ 90°", false, regler(() => deplace.angle += 90));
    bouton("Incliner", false, regler(() => deplace.angle += 15));
    bouton("Miroir", false, regler(() => deplace.miroir *= -1));
    bouton("Annuler", false, () => { deplace = null; choisirOutil("pinceau"); rendre(); });
    bouton("✔ Valider", false, () => choisirOutil("pinceau"));
  }
}
function choisirOutil(o) {
  terminerGeste();
  // un doigt encore posé (lasso, remplir, déplacement) appartient à l'ancien outil : on l'oublie
  if (glisse) { glisse = null; dessinateur = null; }
  if (deplace) validerDeplacement();
  E.outil = o;
  document.querySelectorAll("#outils button").forEach(b => b.classList.toggle("actif", b.dataset.outil === o));
  if (o === "deplacer") preparerDeplacement();
  majBarre();
}
document.querySelectorAll("#outils button[data-outil]").forEach(b => b.onclick = () => { fermerPanneaux(); choisirOutil(b.dataset.outil); });
$("#taille").oninput = e => { E.tailles[cleTaille()] = versTaille(e.target.value); $("#tailleVal").textContent = E.tailles[cleTaille()]; };
$("#opacite").oninput = e => { E.opacite = +e.target.value; $("#opaciteVal").textContent = E.opacite + " %"; };

/* ---------- Panneaux ---------- */
const panneaux = ["#panPinceaux", "#panCouleur", "#panCalques", "#panFormat", "#panFiltres"];
function fermerPanneaux(sauf) { panneaux.forEach(p => { if (p !== sauf) $(p).hidden = true; }); }
// Les barres passent sur deux lignes en portrait : les panneaux ne doivent pas les recouvrir
function placerPanneaux() {
  const haut = $("#barreHaut").getBoundingClientRect().bottom, bas = innerHeight - $("#barreBas").getBoundingClientRect().top;
  for (const p of ["#panFormat", "#panFiltres"]) {
    $(p).style.top = haut + 6 + "px"; $(p).style.maxHeight = innerHeight - haut - 16 + "px";
  }
  for (const p of ["#panPinceaux", "#panCouleur", "#panCalques"]) {
    $(p).style.bottom = bas + 6 + "px"; $(p).style.maxHeight = innerHeight - bas - 16 + "px";
  }
}
addEventListener("resize", () => { if (D) placerPanneaux(); });
function basculer(p) { fermerPanneaux(p); placerPanneaux(); $(p).hidden = !$(p).hidden; }

$("#btnPinceaux").onclick = () => {
  const pan = $("#panPinceaux"); pan.innerHTML = "";
  for (const [k, P] of Object.entries(PINCEAUX)) {
    const b = document.createElement("button"), c = creer(120, 34), x = ctx2d(c);
    if (k === E.pinceau) b.className = "actif";
    const img = pointe(P.pointe, "#2b2d42"), t = Math.min(22, Math.max(5, P.taille / 3));
    x.globalAlpha = Math.max(.15, P.flux * .6);
    for (let i = 0; i <= 100; i += Math.max(1, t * P.esp)) x.drawImage(img, 8 + i - t / 2, 17 + Math.sin(i / 16) * 7 - t / 2, t, t);
    b.append(P.nom, c);
    b.onclick = () => { E.pinceau = k; fermerPanneaux(); majBarre(); };
    pan.append(b);
  }
  basculer("#panPinceaux");
};

/* Couleur */
let tsv = { t: 232, s: .35, v: .26 }, recentes = [];
try {
  const lues = JSON.parse(localStorage.getItem("plume-couleurs"));
  if (Array.isArray(lues)) recentes = lues.filter(c => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)).slice(0, 12);
} catch {}
function tsvVersHex({ t, s, v }) {
  const f = n => { const k = (n + t / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, "0"); };
  return "#" + f(5) + f(3) + f(1);
}
function hexVersTsv(h) {
  const n = parseInt(h.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let t = !d ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { t: (t * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}
function dessinerCarre() {
  const c = $("#carreSV"), x = ctx2d(c), { width: l, height: h } = c;
  x.fillStyle = `hsl(${tsv.t} 100% 50%)`; x.fillRect(0, 0, l, h);
  let g = x.createLinearGradient(0, 0, l, 0); g.addColorStop(0, "#fff"); g.addColorStop(1, "#fff0"); x.fillStyle = g; x.fillRect(0, 0, l, h);
  g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, "#0000"); g.addColorStop(1, "#000"); x.fillStyle = g; x.fillRect(0, 0, l, h);
  x.lineWidth = 3; x.strokeStyle = tsv.v > .55 ? "#000" : "#fff";
  x.beginPath(); x.arc(tsv.s * l, (1 - tsv.v) * h, 8, 0, 7); x.stroke();
}
function majCouleur() {
  $("#pastille").style.background = E.couleur;
  $("#hex").value = E.couleur; $("#teinte").value = tsv.t; dessinerCarre();
}
function choisirCouleur(h) { E.couleur = h; tsv = hexVersTsv(h); majCouleur(); }
function couleurDepuisTsv() { E.couleur = tsvVersHex(tsv); majCouleur(); }
function pastilles(cible, liste) {
  cible.innerHTML = "";
  liste.forEach(c => {
    const b = document.createElement("button");
    b.style.background = c; b.setAttribute("aria-label", c);
    b.onclick = () => choisirCouleur(c);
    cible.append(b);
  });
}
function ajouterRecente(c) {
  if (recentes[0] === c) return;
  recentes = [c, ...recentes.filter(x => x !== c)].slice(0, 12);
  try { localStorage.setItem("plume-couleurs", JSON.stringify(recentes)); } catch {}
  pastilles($("#recentes"), recentes);
}
pastilles($("#palette"), ["#000000", "#2b2d42", "#8d99ae", "#ffffff", "#e63946", "#ff7b00", "#ffd60a", "#80ed99", "#2d6a4f", "#48cae4", "#1d4ed8", "#7c3aed", "#f15bb5", "#ffc8dd", "#8d5524", "#c68642", "#f1c27d", "#ffdbac"]);
pastilles($("#recentes"), recentes);
const toucherCarre = e => {
  const r = $("#carreSV").getBoundingClientRect();
  tsv.s = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  tsv.v = 1 - Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
  couleurDepuisTsv();
};
$("#carreSV").onpointerdown = e => { e.target.setPointerCapture(e.pointerId); toucherCarre(e); };
$("#carreSV").onpointermove = e => { if (e.buttons) toucherCarre(e); };
$("#teinte").oninput = e => { tsv.t = +e.target.value; couleurDepuisTsv(); };
$("#hex").onchange = e => /^#[0-9a-f]{6}$/i.test(e.target.value) ? choisirCouleur(e.target.value.toLowerCase()) : majCouleur();
$("#btnCouleur").onclick = () => basculer("#panCouleur");

/* Calques */
function majCalques() {
  if ($("#panCalques").hidden) return;
  const liste = $("#listeCalques"); liste.innerHTML = "";
  for (let i = D.calques.length - 1; i >= 0; i--) {
    const k = D.calques[i], ligne = document.createElement("div");
    ligne.className = "calque" + (i === D.actif ? " actif" : "");
    const v = creer(92, Math.max(1, Math.round(92 * D.h / D.l))); ctx2d(v).drawImage(k.c, 0, 0, v.width, v.height);
    const nom = document.createElement("span"); nom.textContent = (k.ecrete ? "↳ " : "") + k.nom;
    const petit = (texte, clic) => { const b = document.createElement("button"); b.textContent = texte; b.onclick = e => { e.stopPropagation(); clic(); }; return b; };
    const monter = s => () => {
      const j = i + s;
      if (j < 0 || j >= D.calques.length) return;
      modifierPile(() => { [D.calques[i], D.calques[j]] = [D.calques[j], D.calques[i]]; D.actif = j; });
    };
    ligne.append(v, nom,
      petit("▲", monter(1)), petit("▼", monter(-1)),
      petit(k.visible ? "👁" : "—", () => { k.visible = !k.visible; majCalques(); rendre(); sauverBientot(); }));
    ligne.onclick = () => { terminerGeste(); validerDeplacement(); D.actif = i; if (E.outil === "deplacer") preparerDeplacement(); majCalques(); rendre(); };
    liste.append(ligne);
  }
  $("#calOpacite").value = cal().opacite * 100;
  $("#calMode").value = cal().mode;
  $("#calAlpha").checked = cal().alpha;
  $("#calEcrete").checked = cal().ecrete;
  $("#calFusionner").disabled = D.actif === 0;
  $("#calSupprimer").disabled = D.calques.length === 1;
}
$("#btnCalques").onclick = () => { validerDeplacement(); if (E.outil === "deplacer") choisirOutil("pinceau"); basculer("#panCalques"); majCalques(); };
const maxCalques = (l = D.l, h = D.h) => Math.max(4, Math.min(16, Math.floor(130e6 / (l * h * 4)) + 4));
function ajouterCalque(k) {
  if (D.calques.length >= maxCalques()) return dire("Nombre maximum de calques atteint (" + maxCalques() + ").");
  modifierPile(() => { D.calques.splice(D.actif + 1, 0, k); D.actif++; });
}
const nomLibre = () => { let n = D.calques.length + 1; while (D.calques.some(k => k.nom === "Calque " + n)) n++; return "Calque " + n; };
$("#calAjouter").onclick = () => ajouterCalque(nouveauCalque(nomLibre()));
$("#calDupliquer").onclick = () => ajouterCalque({ ...cal(), c: copie(cal().c), nom: nomLibre() });
$("#calSupprimer").onclick = () => modifierPile(() => { D.calques.splice(D.actif, 1); D.actif = Math.max(0, D.actif - 1); });
$("#calFusionner").onclick = () => {
  if (D.actif === 0) return;
  if (!cal().visible || !D.calques[D.actif - 1].visible) return dire("Affiche les deux calques (œil) avant de les fusionner.");
  modifierPile(() => {
    const haut = cal(), bas = D.calques[D.actif - 1];
    const support = D.calques.slice(0, D.actif).reverse().find(k => !k.ecrete);
    const fusion = { ...bas, c: creer(D.l, D.h), opacite: 1 }, x = ctx2d(fusion.c);
    // Si seul le calque du bas est écrêté, on applique son masque et le résultat ne l'est plus
    const libere = bas.ecrete && !haut.ecrete;
    if (libere) fusion.ecrete = false;
    x.globalAlpha = bas.opacite;
    x.drawImage(libere && support ? ecreter(bas.c, support.c) : bas.c, 0, 0);
    x.globalAlpha = haut.opacite; x.globalCompositeOperation = haut.mode;
    x.drawImage(haut.ecrete && !bas.ecrete ? ecreter(haut.c, bas.c) : haut.c, 0, 0);
    D.calques.splice(D.actif - 1, 2, fusion); D.actif--;
  });
};
// pendant qu'un curseur glisse, inutile de redessiner toutes les vignettes
const regler = (id, evenement, f) => $(id).addEventListener(evenement, e => { f(e.target); if (evenement !== "input") majCalques(); rendre(); sauverBientot(); });
regler("#calOpacite", "input", t => cal().opacite = t.value / 100);
regler("#calMode", "change", t => cal().mode = t.value);
regler("#calAlpha", "change", t => cal().alpha = t.checked);
regler("#calEcrete", "change", t => cal().ecrete = t.checked);
$("#doigtDessine").onchange = e => E.doigtDessine = e.target.checked;

/* ---------- Barre du haut ---------- */
$("#btnAnnuler").onclick = annuler;
$("#btnRefaire").onclick = refaire;
$("#btnCentrer").onclick = centrer;
$("#btnMiroirVue").onclick = e => { vue.miroir = !vue.miroir; vue.r = -vue.r; e.target.classList.toggle("actif", vue.miroir); rafraichir(); };
const SYM = { aucune: "Symétrie", verticale: "Symétrie ↔", horizontale: "Symétrie ↕", quatre: "Symétrie ✚", rosace: "Symétrie ✳" };
$("#btnSymetrie").onclick = e => {
  const cles = Object.keys(SYM);
  E.symetrie = cles[(cles.indexOf(E.symetrie) + 1) % cles.length];
  e.target.textContent = SYM[E.symetrie];
  e.target.classList.toggle("actif", E.symetrie !== "aucune");
  rendre();
};
$("#btnImporter").onclick = () => $("#fichierPhoto").click();
function quartDeTour(source, quarts) {
  const couche = quarts % 2, c = creer(couche ? source.height : source.width, couche ? source.width : source.height), x = ctx2d(c);
  x.translate(c.width / 2, c.height / 2);
  x.rotate(quarts * Math.PI / 2);
  x.drawImage(source, -source.width / 2, -source.height / 2);
  return c;
}
let quartsPhoto = 0, photo = null;
function apercuPhoto() {
  const c = $("#apercuPhoto"), x = ctx2d(c), tournee = quartDeTour(photo, quartsPhoto);
  const r = Math.min(c.width / tournee.width, c.height / tournee.height);
  x.clearRect(0, 0, c.width, c.height);
  x.drawImage(tournee, (c.width - tournee.width * r) / 2, (c.height - tournee.height * r) / 2, tournee.width * r, tournee.height * r);
}
$("#photoGauche").onclick = () => { quartsPhoto = (quartsPhoto + 3) % 4; apercuPhoto(); };
$("#photoDroite").onclick = () => { quartsPhoto = (quartsPhoto + 1) % 4; apercuPhoto(); };
$("#fichierPhoto").onchange = async e => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f || !D) return;
  const d = D;
  try {
    const img = await createImageBitmap(f);
    if (D !== d || occupe) return img.close();
    // réduite dès le départ : une photo d'appareil est bien plus grande que la feuille
    const r = Math.min(1, 2048 / Math.max(img.width, img.height));
    photo = creer(Math.max(1, Math.round(img.width * r)), Math.max(1, Math.round(img.height * r)));
    ctx2d(photo).drawImage(img, 0, 0, photo.width, photo.height);
    img.close();
  } catch { return dire("Impossible de lire cette image."); }
  quartsPhoto = 0; $("#photoFeuille").checked = false; apercuPhoto();
  const dlg = $("#dlgPhoto");
  dlg.returnValue = "non";
  dlg.onclose = () => {
    if (dlg.returnValue === "oui" && D === d) poserPhoto(quartDeTour(photo, quartsPhoto), $("#photoFeuille").checked);
    photo = null;
  };
  dlg.showModal();
};
function poserPhoto(image, adapter) {
  terminerGeste(); validerDeplacement();
  const e = 2048 / Math.max(image.width, image.height);
  const [l, h] = adapter ? [image.width, image.height].map(n => Math.max(64, Math.round(n * e))) : [D.l, D.h];
  // vérifié avec la taille finale, pour ne pas changer la feuille puis refuser la photo
  if (D.calques.length >= maxCalques(l, h)) return dire("Nombre maximum de calques atteint.");
  if (adapter) changerFormat(l, h);
  const k = nouveauCalque(nomLibre()), r = Math.min(D.l / image.width, D.h / image.height);
  ctx2d(k.c).drawImage(image, (D.l - image.width * r) / 2, (D.h - image.height * r) / 2, image.width * r, image.height * r);
  ajouterCalque(k);
  if (E.outil === "deplacer") preparerDeplacement();
}

/* ---------- Format de la feuille ---------- */
const FORMATS = [
  ["Portrait", 1440, 2048], ["Paysage", 2048, 1440], ["Carré", 1600, 1600],
  ["Photo debout", 1536, 2048], ["Photo couchée", 2048, 1536], ["Écran large", 1920, 1080],
  ["Téléphone", 1080, 1920], ["Bannière", 2048, 768],
];
function tuileFormat(nom, l, h, actif, clic) {
  const b = document.createElement("button"), forme = document.createElement("i"), r = 38 / Math.max(l, h);
  b.type = "button"; if (actif) b.className = "actif";
  forme.style.width = l * r + "px"; forme.style.height = h * r + "px";
  b.append(forme, nom); b.onclick = clic;
  return b;
}
let formatChoisi = 0;
function listeNouveau() {
  const cible = $("#nvFormats"); cible.innerHTML = "";
  FORMATS.forEach(([nom, l, h], i) => cible.append(tuileFormat(nom, l, h, i === formatChoisi, () => { formatChoisi = i; listeNouveau(); })));
}
function creerSurfaces(l, h) {
  [trait, tmp, comp, masque] = [creer(l, h), creer(l, h), creer(l, h), creer(l, h)];
  traitX = ctx2d(trait); tmpX = ctx2d(tmp); compX = comp.getContext("2d", { willReadFrequently: false });
}
// angle en quarts de tour ; sans rotation, le dessin est ajusté en entier dans la nouvelle feuille
function changerFormat(l, h, quarts = 0) {
  terminerGeste(); validerDeplacement();
  if (l === D.l && h === D.h && !quarts) return;
  const avant = { l: D.l, h: D.h, calques: D.calques, actif: D.actif };
  const echelle = quarts ? 1 : Math.min(l / D.l, h / D.h);
  const calques = D.calques.map(k => {
    const c = creer(l, h), x = ctx2d(c);
    x.translate(l / 2, h / 2); x.rotate(quarts * Math.PI / 2); x.scale(echelle, echelle);
    x.drawImage(k.c, -D.l / 2, -D.h / 2);
    return { ...k, c };
  });
  const apres = { l, h, calques, actif: D.actif };
  const poser = s => {
    oublierSelection(); D.l = s.l; D.h = s.h; D.calques = [...s.calques]; D.actif = s.actif;
    creerSurfaces(s.l, s.h); if (deplace) preparerDeplacement(); majBarre(); centrer(); rendre();
  };
  poser(apres);
  memoriser({ octets: calques.length * (avant.l * avant.h + l * h) * 4, defaire: () => poser(avant), refaire: () => poser(apres) });
  if (E.outil === "deplacer") preparerDeplacement();
  majCalques();
}
function listeFormat() {
  const cible = $("#listeFormats"); cible.innerHTML = "";
  FORMATS.forEach(([nom, l, h]) => cible.append(tuileFormat(nom, l, h, l === D.l && h === D.h, () => { changerFormat(l, h); listeFormat(); })));
}
$("#btnFormat").onclick = () => { listeFormat(); basculer("#panFormat"); };
$("#tournerGauche").onclick = () => { changerFormat(D.h, D.l, 3); listeFormat(); };
$("#tournerDroite").onclick = () => { changerFormat(D.h, D.l, 1); listeFormat(); };

$("#btnExporter").onclick = async () => {
  terminerGeste(); validerDeplacement(); composer(compX);
  const blob = await new Promise(ok => comp.toBlob(ok, "image/png"));
  if (!blob || !D) return dire("Impossible de préparer l'image.");
  const nom = (D.nom.replace(/[\\/:*?"<>|]/g, "-") || "dessin") + ".png";
  const fichier = new File([blob], nom, { type: "image/png" });
  if (navigator.canShare && navigator.canShare({ files: [fichier] })) {
    try { await navigator.share({ files: [fichier] }); return; } catch (err) { if (err.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = nom; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  dire("Image enregistrée dans les téléchargements.");
};

/* ---------- Sauvegarde automatique ---------- */
let minuterie = null, file = Promise.resolve(true), aSauver = false, depuis = 0, enCours = 0, occupe = false;
function programmer(delai) { clearTimeout(minuterie); minuterie = setTimeout(sauverAuCalme, delai); }
// 1,5 s après le dernier changement, et jamais plus de 8 s après le premier
function sauverBientot() {
  aSauver = true; depuis = depuis || Date.now();
  programmer(Math.max(0, Math.min(1500, depuis + 8000 - Date.now())));
}
// on n'enregistre pas au milieu d'un trait, ni pendant qu'un enregistrement est en cours
function sauverAuCalme() { if (geste || enCours) programmer(400); else sauver(); }
const enBlob = c => new Promise((ok, ko) => c.toBlob(b => b ? ok(b) : ko(new Error("image")), "image/png"));
// Renvoie une promesse : vrai si tout est enregistré
function sauver() {
  clearTimeout(minuterie); minuterie = null;
  if (!D || !aSauver) return file;
  if (imagesPerdues || D.calques.some(k => ctx2d(k.c).isContextLost?.())) { perteImages(); return Promise.resolve(false); }
  aSauver = false; depuis = 0;
  const d = D;
  composer(compX); aComposer = false;
  const mini = creer(Math.round(400 * d.l / Math.max(d.l, d.h)), Math.round(400 * d.h / Math.max(d.l, d.h)));
  ctx2d(mini).drawImage(comp, 0, 0, mini.width, mini.height);
  // toBlob fige l'image au moment de l'appel : inutile de copier chaque calque
  const calques = d.calques.map(k => ({ ...k })), actif = d.actif, { l, h } = d;
  const encodage = Promise.all([enBlob(mini), ...calques.map(k => enBlob(k.c))]);
  encodage.catch(() => {});
  enCours++;
  file = file.then(() => encodage).then(async ([apercu, ...images]) => {
    if (imagesPerdues) return false;
    await transaction(["fiches", "dessins"], "readwrite", t => {
      t.objectStore("fiches").put({ id: d.id, nom: d.nom, l, h, maj: Date.now(), apercu });
      t.objectStore("dessins").put({ id: d.id, fond: d.fond, actif, calques: calques.map((k, i) => ({ ...k, c: images[i] })) });
    });
    return true;
  }).catch(() => {
    dire("Sauvegarde impossible : la tablette manque peut-être de place.");
    if (D === d) { aSauver = true; programmer(15000); }   // nouvel essai plus tard
    return false;
  }).finally(() => enCours--);
  return file;
}
// Appli mise en arrière-plan ou fermée : on garde le trait et le déplacement en cours
function mettreAlAbri() {
  if (!D) return;
  terminerGeste();
  if (deplaceModifie()) { validerDeplacement(); preparerDeplacement(); }
  doigts.clear(); dessinateur = null; glisse = pincement = tape = null;
  sauver();
}
document.addEventListener("visibilitychange", () => { if (document.hidden) mettreAlAbri(); else if (imagesPerdues) location.reload(); });
vueC.addEventListener("contextlost", perteImages);
addEventListener("pagehide", mettreAlAbri);

/* ---------- Galerie ---------- */
function preparer(d) {
  D = d; annules = []; refaits = []; geste = null; deplace = null; dessinateur = null; doigts.clear();
  glisse = pincement = tape = null; aSauver = false; depuis = 0; clearTimeout(minuterie); quitterQuandMeme = 0;
  oublierSelection(); creerSurfaces(d.l, d.h);
  memoireMax = (navigator.deviceMemory || 4) <= 2 ? 90e6 : 220e6;
  $("#galerie").hidden = true; $("#atelier").hidden = false;
  fermerPanneaux(); choisirOutil("pinceau"); majHistorique(); majCouleur();
  requestAnimationFrame(() => { centrer(); rendre(); });
}
async function ouvrir(id) {
  if (occupe) return;   // deux touches rapides n'ouvrent qu'un dessin
  occupe = true;
  try {
    const fiche = await lire("fiches", id), d = await lire("dessins", id);
    const calques = await Promise.all(d.calques.map(async k => {
      const c = creer(fiche.l, fiche.h), image = await createImageBitmap(k.c);
      ctx2d(c).drawImage(image, 0, 0); image.close();
      return { ...k, c };
    }));
    preparer({ id, nom: fiche.nom, l: fiche.l, h: fiche.h, fond: d.fond, calques, actif: d.actif });
  } catch { dire("Impossible d'ouvrir ce dessin."); }
  finally { occupe = false; }
}
let adresses = [];
async function galerie() {
  const fiches = (await tout("fiches")).sort((a, b) => b.maj - a.maj);
  adresses.forEach(URL.revokeObjectURL); adresses = [];
  const g = $("#grille"); g.innerHTML = "";
  $("#vide").hidden = fiches.length > 0;
  for (const f of fiches) {
    const carte = document.createElement("div"); carte.className = "carte";
    const img = document.createElement("img"); img.alt = f.nom;
    if (f.apercu instanceof Blob) { img.src = URL.createObjectURL(f.apercu); adresses.push(img.src); }
    img.onclick = () => ouvrir(f.id);
    const nom = document.createElement("span"); nom.textContent = f.nom;
    const actions = document.createElement("div");
    const b = (texte, titre, clic) => { const x = document.createElement("button"); x.textContent = texte; x.title = titre; actions.append(x);
      x.onclick = async () => { try { await clic(); } catch { dire("Action impossible : la tablette manque peut-être de place."); } };
      return x; };
    b("✏️", "Renommer", async () => {
      const n = await demander("Nouveau nom", f.nom);
      if (n) { await transaction(["fiches"], "readwrite", t => t.objectStore("fiches").put({ ...f, nom: n })); galerie(); }
    });
    b("⧉", "Dupliquer", async () => {
      const d = await lire("dessins", f.id), id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
      await transaction(["fiches", "dessins"], "readwrite", t => {
        t.objectStore("fiches").put({ ...f, id, nom: f.nom + " (copie)", maj: Date.now() });
        t.objectStore("dessins").put({ ...d, id });
      });
      galerie();
    });
    const suppr = b("🗑", "Supprimer", async () => {
      // deux touches pour supprimer, contre les fausses manipulations
      if (!suppr.dataset.sur) {
        suppr.dataset.sur = "1"; suppr.textContent = "Sûr ?";
        setTimeout(() => { delete suppr.dataset.sur; suppr.textContent = "🗑"; }, 3000);
        return;
      }
      await transaction(["fiches", "dessins"], "readwrite", t => { t.objectStore("fiches").delete(f.id); t.objectStore("dessins").delete(f.id); });
      galerie();
    });
    carte.append(img, nom, actions); g.append(carte);
  }
}
let quitterQuandMeme = 0;
$("#btnRetour").onclick = async () => {
  if (occupe || !D) return;
  terminerGeste(); validerDeplacement();
  // l'atelier est figé pendant l'enregistrement : aucun trait ne peut se perdre
  occupe = true; $("#atelier").inert = true;
  let reussi = false;
  try { reussi = await sauver(); }
  catch { dire("Sauvegarde impossible."); }
  finally { occupe = false; $("#atelier").inert = false; }
  if (!reussi && Date.now() - quitterQuandMeme > 8000) {
    quitterQuandMeme = Date.now();
    if (E.outil === "deplacer") preparerDeplacement();
    return dire("Pas enregistré ! Touche « Partager » pour garder l'image, ou encore « Mes dessins » pour quitter.");
  }
  clearTimeout(minuterie); aSauver = false; file = Promise.resolve(true);
  oublierSelection();
  D = null; annules = []; refaits = []; trait = tmp = comp = masque = traitX = tmpX = compX = null;
  $("#atelier").hidden = true; $("#galerie").hidden = false;
  galerie();
};
$("#btnNouveau").onclick = () => {
  if (occupe) return;
  const d = $("#dlgNouveau");
  $("#nvNom").value = "Mon dessin " + ($("#grille").children.length + 1);
  listeNouveau();
  d.returnValue = "non"; d.showModal();
};
$("#dlgNouveau").onclose = () => {
  if ($("#dlgNouveau").returnValue !== "oui") return;
  const [, l, h] = FORMATS[formatChoisi];
  const id = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
  const d = { id, nom: $("#nvNom").value.trim() || "Mon dessin", l, h, fond: $("#nvTransparent").checked ? null : "#ffffff", calques: [], actif: 0 };
  D = d;
  d.calques.push(nouveauCalque("Calque 1"));
  preparer(d);
  aSauver = true;
  requestAnimationFrame(() => sauver());
};
document.querySelectorAll("dialog [data-annuler]").forEach(b => b.onclick = () => b.closest("dialog").close("non"));

let delaiToast;
function dire(message) {
  const t = $("#toast");
  t.textContent = message; t.hidden = false;
  clearTimeout(delaiToast); delaiToast = setTimeout(() => t.hidden = true, 2800);
}

ouvrirBase().then(b => { base = b; galerie(); }).catch(() => dire("Le stockage est bloqué sur ce navigateur."));
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
