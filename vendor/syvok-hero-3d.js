/* Syvok hero + loader patch — CLASSIC script, loaded in <head> before the chunks.
   Hooks the chunk's own three.js (r128) via window.__THREE_DEVTOOLS__, patches the
   hero scene's symbol group so Trionn's symbol becomes the Syvok S (syvok-3d-logo.glb),
   and draws the S in the loader frame. No second three.js, no importmap, no chunk edits.
   The chunk's lines, sparks, blast, intro, pin, sounds and scroll behaviour are untouched.
   Round 3 (Nov 2026): the S is split into ~18 contiguous plates (region-growing),
   assigned to the largest original mesh slots; the ORIGINAL Trionn materials and
   lights are kept untouched (black glass + drifting orange point lights = the
   warm "pointed light" hot spot). Only geometry is supplied; the motion loop,
   flash code and raycaster are Trionn's own. */
(function () {
'use strict';

/* ---------------- config ---------------- */
var GLB_URL = '/syvok-3d-logo.glb';
var S_TARGET_HEIGHT = 2.15;   /* world units tall in group space (Trionn's symbol ~2.1) */
var CREASE_ANGLE = 30;        /* deg — creased-normal smoothing threshold for the S */
var EDGE_ANGLE = 30;          /* deg — dihedral threshold for the wireframe edges */
var SEG_MEAN_DEG = 25;        /* region-grow: neighbour normal vs region mean normal */
var SEG_DIH_DEG = 20;         /* region-grow: dihedral to the growing face */
var SEG_TARGET_PIECES = 18;   /* merge smallest-first until this many plates (Trionn ~18) */
var S_PATH = 'M50.70,0.00 L49.83,0.00 L42.40,4.02 L20.23,16.89 L7.31,24.87 L3.69,27.75 L3.43,29.09 L3.36,57.11 L3.56,57.92 L4.23,58.92 L5.77,60.33 L24.25,74.47 L24.65,75.14 L22.78,76.89 L6.97,88.15 L3.76,90.70 L3.29,91.37 L-0.06,101.62 L0.08,102.43 L1.22,103.63 L10.26,110.07 L23.31,118.65 L46.28,133.06 L48.16,134.00 L49.03,134.00 L55.52,130.51 L95.70,106.78 L96.11,105.71 L96.17,76.49 L95.97,75.68 L94.97,74.54 L84.25,66.50 L75.21,59.26 L74.88,58.32 L75.75,56.98 L79.83,53.83 L93.23,44.78 L95.70,42.83 L99.99,32.71 L99.79,31.91 L98.65,30.70 L93.23,26.95 L80.37,18.57 L65.64,9.59 Z';
var S_VB_H = 134;

/* ---------------- state ---------------- */
var glbData = null;
var pendingPatch = null; /* {scene, group} waiting for the GLB */
var patchedScenes = new WeakMap();
var wrappedRenderers = new WeakSet();
var mouseX = 0, mouseY = 0;
window.addEventListener('mousemove', function (e) {
  mouseX = (e.clientX / window.innerWidth) * 2 - 1;
  mouseY = -((e.clientY / window.innerHeight) * 2 - 1);
}, { passive: true });

/* ---------------- tiny GLB parser (header / JSON / BIN, uint32 indices, float32 positions) ---------------- */
function parseGLB(buf) {
  var dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('bad glTF magic');
  var total = dv.getUint32(8, true), off = 12, json = null, bin = null;
  while (off < total) {
    var clen = dv.getUint32(off, true), ctype = dv.getUint32(off + 4, true);
    if (ctype === 0x4E4F534A) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, off + 8, clen)));
    else if (ctype === 0x004E4942) bin = new Uint8Array(buf, off + 8, clen);
    off += 8 + clen;
  }
  if (!json || !bin) throw new Error('glTF missing JSON/BIN chunk');
  var prim = json.meshes[0].primitives[0];
  function readAccessor(ai) {
    var a = json.accessors[ai], bv = json.bufferViews[a.bufferView];
    var nComp = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    var start = (bv.byteOffset || 0) + (a.byteOffset || 0);
    var count = a.count * nComp;
    var stride = bv.byteStride || 0;
    function slice(T, bytes) {
      if (!stride || stride === bytes) return new T(bin.buffer, bin.byteOffset + start, count);
      var out = new T(count);
      for (var i = 0; i < a.count; i++) out.set(new T(bin.buffer, bin.byteOffset + start + i * stride, nComp), i * nComp);
      return out;
    }
    if (a.componentType === 5126) return slice(Float32Array, 4);
    if (a.componentType === 5125) return slice(Uint32Array, 4);
    if (a.componentType === 5123) return slice(Uint16Array, 2);
    throw new Error('unsupported accessor componentType ' + a.componentType);
  }
  return { positions: readAccessor(prim.attributes.POSITION), indices: readAccessor(prim.indices) };
}

fetch(GLB_URL).then(function (r) {
  if (!r.ok) throw new Error('GLB HTTP ' + r.status);
  return r.arrayBuffer();
}).then(parseGLB).then(function (d) {
  glbData = d;
  if (pendingPatch) {
    var p = pendingPatch; pendingPatch = null;
    patchedScenes.set(p.scene, patchGroup(p.scene, p.group));
  }
}).catch(function (err) {
  if (window.console) console.error('[syvok] GLB failed to load:', err);
});

/* ---------------- three.js hook: observe -> wrap renderer.render ---------------- */
if (typeof window.__THREE_DEVTOOLS__ === 'undefined') {
  window.__THREE_DEVTOOLS__ = new EventTarget();
}
window.__THREE_DEVTOOLS__.addEventListener('observe', function (ev) {
  var obj = ev.detail;
  if (!obj || typeof obj.render !== 'function' || !obj.domElement) return; /* WebGLRenderer only */
  if (wrappedRenderers.has(obj)) return;
  wrappedRenderers.add(obj);
  var origRender = obj.render;
  obj.render = function (scene, camera) {
    if (scene && camera && camera.isPerspectiveCamera) {
      var st = patchedScenes.get(scene);
      if (st === undefined) { st = tryPatch(scene, obj); patchedScenes.set(scene, st); }
      if (st && st.pending && glbData) { st = patchGroup(st.scene, st.group, obj); patchedScenes.set(scene, st); }
      if (st && st.group && !st.pending) driveSway(st);
    }
    return origRender.call(this, scene, camera);
  };
});

/* Identify the hero scene structurally: a Group with 6+ children holding
   MeshPhysicalMaterial meshes and LineSegments. Everything else renders untouched. */
function tryPatch(scene, renderer) {
  var group = null;
  for (var i = 0; i < scene.children.length; i++) {
    var c = scene.children[i];
    if (!c.isGroup || c.children.length < 6) continue;
    var phys = 0, edges = 0;
    for (var j = 0; j < c.children.length; j++) {
      var ch = c.children[j];
      if (ch.isMesh && ch.material && ch.material.isMeshPhysicalMaterial) phys++;
      if (ch.isLineSegments) edges++;
    }
    if (phys >= 3 && edges >= 2) { group = c; break; }
  }
  if (!group) return null;
  if (!glbData) {
    /* GLB not here yet: hide Trionn's pieces so its symbol is never visible, patch on arrival. */
    for (var k = 0; k < group.children.length; k++) group.children[k].visible = false;
    pendingPatch = { scene: scene, group: group };
    return { scene: scene, group: group, pending: true };
  }
  return patchGroup(scene, group, renderer);
}

/* ---------------- geometry helpers (plain numbers; no three.js classes needed) ---------------- */
function faceNormals(P, I) {
  var nT = I.length / 3, out = new Float32Array(nT * 3);
  for (var t = 0; t < nT; t++) {
    var a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3;
    var abx = P[b] - P[a], aby = P[b + 1] - P[a + 1], abz = P[b + 2] - P[a + 2];
    var acx = P[c] - P[a], acy = P[c + 1] - P[a + 1], acz = P[c + 2] - P[a + 2];
    var nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
    var l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    out[t * 3] = nx / l; out[t * 3 + 1] = ny / l; out[t * 3 + 2] = nz / l;
  }
  return out;
}

/* Region-growing segmentation: split the S triangles into ~18 contiguous plates.
   Seeds largest-first; a neighbour joins if its normal is within SEG_MEAN_DEG of
   the region's mean normal and the dihedral to the growing face is < SEG_DIH_DEG.
   Then merge smallest-first into the adjacent region with the longest shared
   boundary (tie-break: most similar normal) until SEG_TARGET_PIECES remain.
   Returns { region: Int32Array(nT), pieces: [{tris, area, normal}] }. */
function segmentPieces(P, I, faceN, faceArea) {
  var nT = I.length / 3;
  var edgeMap = new Map();
  function ekey(a, b) { return a < b ? a * 100000 + b : b * 100000 + a; }
  for (var t = 0; t < nT; t++) {
    for (var k = 0; k < 3; k++) {
      var a = I[t * 3 + k], b = I[t * 3 + (k + 1) % 3];
      var kk = ekey(a, b), arr = edgeMap.get(kk);
      if (!arr) { arr = []; edgeMap.set(kk, arr); }
      arr.push(t);
    }
  }
  var adj = new Array(nT), sharedLen = new Map();
  for (var t0 = 0; t0 < nT; t0++) adj[t0] = [];
  edgeMap.forEach(function (faces, kk) {
    if (faces.length !== 2) return;
    var t1 = faces[0], t2 = faces[1];
    adj[t1].push(t2); adj[t2].push(t1);
    var va = Math.floor(kk / 100000), vb = kk % 100000;
    var dx = P[va * 3] - P[vb * 3], dy = P[va * 3 + 1] - P[vb * 3 + 1], dz = P[va * 3 + 2] - P[vb * 3 + 2];
    var len = Math.sqrt(dx * dx + dy * dy + dz * dz);
    sharedLen.set(t1 * 100000 + t2, len); sharedLen.set(t2 * 100000 + t1, len);
  });

  var cosMean = Math.cos(SEG_MEAN_DEG * Math.PI / 180), cosDih = Math.cos(SEG_DIH_DEG * Math.PI / 180);
  var order = new Array(nT);
  for (var i0 = 0; i0 < nT; i0++) order[i0] = i0;
  order.sort(function (x, y) { return faceArea[y] - faceArea[x] || x - y; });

  var region = new Int32Array(nT).fill(-1);
  var regions = []; /* {mean:[x,y,z], area, tris:[]} */
  for (var oi = 0; oi < nT; oi++) {
    var seed = order[oi];
    if (region[seed] >= 0) continue;
    var rid = regions.length;
    region[seed] = rid;
    var tris = [seed];
    var mx = faceN[seed * 3], my = faceN[seed * 3 + 1], mz = faceN[seed * 3 + 2];
    var wsum = faceArea[seed];
    var queue = [seed], qh = 0;
    while (qh < queue.length) {
      var ct = queue[qh++];
      var cnx = faceN[ct * 3], cny = faceN[ct * 3 + 1], cnz = faceN[ct * 3 + 2];
      var nbs = adj[ct];
      for (var ni = 0; ni < nbs.length; ni++) {
        var nb = nbs[ni];
        if (region[nb] >= 0) continue;
        var nnx = faceN[nb * 3], nny = faceN[nb * 3 + 1], nnz = faceN[nb * 3 + 2];
        if (nnx * mx + nny * my + nnz * mz < cosMean) continue;
        if (nnx * cnx + nny * cny + nnz * cnz < cosDih) continue;
        region[nb] = rid; tris.push(nb); queue.push(nb);
        mx = mx * wsum + nnx * faceArea[nb]; my = my * wsum + nny * faceArea[nb]; mz = mz * wsum + nnz * faceArea[nb];
        wsum += faceArea[nb];
        var ml = Math.sqrt(mx * mx + my * my + mz * mz) || 1; mx /= ml; my /= ml; mz /= ml;
      }
    }
    regions.push({ mean: [mx, my, mz], area: wsum, tris: tris });
  }

  function aliveCount() { var c = 0; for (var i = 0; i < regions.length; i++) if (regions[i].area > 0) c++; return c; }
  while (aliveCount() > SEG_TARGET_PIECES) {
    var si = -1, sArea = Infinity;
    for (var i = 0; i < regions.length; i++) if (regions[i].area > 0 && regions[i].area < sArea) { sArea = regions[i].area; si = i; }
    if (si < 0) break;
    var neigh = new Map();
    var stris = regions[si].tris;
    for (var ti = 0; ti < stris.length; ti++) {
      var tt = stris[ti], tnbs = adj[tt];
      for (var tj = 0; tj < tnbs.length; tj++) {
        var rj = region[tnbs[tj]];
        if (rj !== si) neigh.set(rj, (neigh.get(rj) || 0) + (sharedLen.get(tt * 100000 + tnbs[tj]) || 0));
      }
    }
    if (!neigh.size) break;
    var best = -1, bestLen = -1, bestDot = -2;
    neigh.forEach(function (len, rj) {
      var d = regions[rj].mean[0] * regions[si].mean[0] + regions[rj].mean[1] * regions[si].mean[1] + regions[rj].mean[2] * regions[si].mean[2];
      if (len > bestLen || (len === bestLen && d > bestDot)) { bestLen = len; bestDot = d; best = rj; }
    });
    for (var ti2 = 0; ti2 < stris.length; ti2++) region[stris[ti2]] = best;
    regions[best].tris = regions[best].tris.concat(stris);
    var nmx = regions[best].mean[0] * regions[best].area + regions[si].mean[0] * regions[si].area;
    var nmy = regions[best].mean[1] * regions[best].area + regions[si].mean[1] * regions[si].area;
    var nmz = regions[best].mean[2] * regions[best].area + regions[si].mean[2] * regions[si].area;
    var nml = Math.sqrt(nmx * nmx + nmy * nmy + nmz * nmz) || 1;
    regions[best].mean = [nmx / nml, nmy / nml, nmz / nml];
    regions[best].area += regions[si].area;
    regions[si].area = 0; regions[si].tris = [];
  }

  var pieces = [], remap = new Int32Array(regions.length).fill(-1);
  for (var i2 = 0; i2 < regions.length; i2++) {
    if (regions[i2].area > 0) { remap[i2] = pieces.length; pieces.push({ tris: regions[i2].tris, area: regions[i2].area, normal: regions[i2].mean }); }
  }
  for (var t3 = 0; t3 < nT; t3++) region[t3] = remap[region[t3]];
  return { region: region, pieces: pieces };
}

/* Creased normals: per (triangle, corner), average the normals of adjacent faces
   in the SAME region whose angle to this face is below the threshold — smooth on
   flats, hard creases at region boundaries and sharp edges. */
function creasedCornerNormals(P, I, faceN, thresholdDeg, region) {
  var nT = I.length / 3, nV = P.length / 3;
  var adj = new Array(nV);
  for (var v = 0; v < nV; v++) adj[v] = [];
  for (var t = 0; t < nT; t++) for (var k = 0; k < 3; k++) adj[I[t * 3 + k]].push(t);
  var cosT = Math.cos(thresholdDeg * Math.PI / 180);
  var out = new Float32Array(I.length * 3);
  for (var t2 = 0; t2 < nT; t2++) {
    var fnx = faceN[t2 * 3], fny = faceN[t2 * 3 + 1], fnz = faceN[t2 * 3 + 2];
    for (var k2 = 0; k2 < 3; k2++) {
      var vi = I[t2 * 3 + k2], sx = 0, sy = 0, sz = 0;
      var list = adj[vi];
      for (var f = 0; f < list.length; f++) {
        var ft = list[f];
        if (region && region[ft] !== region[t2]) continue;
        if (faceN[ft * 3] * fnx + faceN[ft * 3 + 1] * fny + faceN[ft * 3 + 2] * fnz > cosT) {
          sx += faceN[ft * 3]; sy += faceN[ft * 3 + 1]; sz += faceN[ft * 3 + 2];
        }
      }
      var ll = Math.sqrt(sx * sx + sy * sy + sz * sz), o = (t2 * 3 + k2) * 3;
      if (ll > 1e-9) { out[o] = sx / ll; out[o + 1] = sy / ll; out[o + 2] = sz / ll; }
      else { out[o] = fnx; out[o + 1] = fny; out[o + 2] = fnz; }
    }
  }
  return out;
}

/* Feature edges: shared edges whose two faces meet at more than angleDeg.
   Returns group-space endpoint pairs (positions already centred + scaled). */
function featureEdges(P, I, faceN, angleDeg, scx, scy, S) {
  var nT = I.length / 3, map = new Map();
  function key(a, b) { return a < b ? a * 10002 + b : b * 10002 + a; }
  for (var t = 0; t < nT; t++) {
    var vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    for (var k = 0; k < 3; k++) {
      var kk = key(vs[k], vs[(k + 1) % 3]), arr = map.get(kk);
      if (!arr) { arr = []; map.set(kk, arr); }
      arr.push(t);
    }
  }
  var cosT = Math.cos(angleDeg * Math.PI / 180), out = [];
  map.forEach(function (faces, kk) {
    if (faces.length !== 2) return;
    var f0 = faces[0], f1 = faces[1];
    var d = faceN[f0 * 3] * faceN[f1 * 3] + faceN[f0 * 3 + 1] * faceN[f1 * 3 + 1] + faceN[f0 * 3 + 2] * faceN[f1 * 3 + 2];
    if (d < cosT) {
      var a = Math.floor(kk / 10002), b = kk % 10002;
      out.push((P[a * 3] - scx) * S, (P[a * 3 + 1] - scy) * S, P[a * 3 + 2] * S,
               (P[b * 3] - scx) * S, (P[b * 3 + 1] - scy) * S, P[b * 3 + 2] * S);
    }
  });
  return out;
}

/* ---------------- the patch: replace Trionn's symbol content with the S ---------------- */
function patchGroup(scene, group, renderer) {
  var st = { scene: scene, group: group, pending: false, rx: 0.08, ry: -0.35, smx: 0, smy: 0,
             baseY: group.position.y, lastBob: 0, rotationReady: false };

  /* Split children into per-shape buckets: meshes between the two LineSegments of a shape.
     (Children are ordered [shape0 meshes, edge, edge, shape1 meshes, edge, edge, ...].) */
  var meshes = [], edgeObjs = [], buckets = [], cur = [];
  for (var i = 0; i < group.children.length; i++) {
    var ch = group.children[i];
    if (ch.isLineSegments) { edgeObjs.push(ch); if (cur.length) { buckets.push(cur); cur = []; } }
    else if (ch.isMesh) { meshes.push(ch); cur.push(ch); }
  }
  if (cur.length) buckets.push(cur);

  /* Recompute each mesh's explodeDir exactly like the chunk did:
     normalize(normalize(clusterCentroid - shapeBBoxCenter)*0.6 + clusterNormal*0.4). */
  var bucketCentre = buckets.map(function (b) {
    var mnx = 1e9, mny = 1e9, mnz = 1e9, mxx = -1e9, mxy = -1e9, mxz = -1e9;
    b.forEach(function (bm) {
      var bp = bm.geometry.attributes.position.array;
      for (var w = 0; w < bp.length; w += 3) {
        if (bp[w] < mnx) mnx = bp[w]; if (bp[w] > mxx) mxx = bp[w];
        if (bp[w + 1] < mny) mny = bp[w + 1]; if (bp[w + 1] > mxy) mxy = bp[w + 1];
        if (bp[w + 2] < mnz) mnz = bp[w + 2]; if (bp[w + 2] > mxz) mxz = bp[w + 2];
      }
    });
    return [(mnx + mxx) / 2, (mny + mxy) / 2, (mnz + mxz) / 2];
  });
  var meshInfo = meshes.map(function (m) {
    var bi = 0;
    for (var q = 0; q < buckets.length; q++) if (buckets[q].indexOf(m) >= 0) { bi = q; break; }
    var pos = m.geometry.attributes.position.array, nor = m.geometry.attributes.normal.array;
    var n = pos.length / 3, cx = 0, cy = 0, cz = 0, anx = 0, any = 0, anz = 0;
    for (var v = 0; v < n; v++) {
      cx += pos[v * 3]; cy += pos[v * 3 + 1]; cz += pos[v * 3 + 2];
      anx += nor[v * 3]; any += nor[v * 3 + 1]; anz += nor[v * 3 + 2];
    }
    cx /= n; cy /= n; cz /= n;
    var al = Math.sqrt(anx * anx + any * any + anz * anz) || 1; anx /= al; any /= al; anz /= al;
    var bc = bucketCentre[bi];
    var rx = cx - bc[0], ry = cy - bc[1], rz = cz - bc[2];
    var rl = Math.sqrt(rx * rx + ry * ry + rz * rz) || 1; rx /= rl; ry /= rl; rz /= rl;
    var ex = rx * 0.6 + anx * 0.4, ey = ry * 0.6 + any * 0.4, ez = rz * 0.6 + anz * 0.4;
    var el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
    /* original surface area of this slot (for largest-slot selection) */
    var area = 0, idx = m.geometry.index ? m.geometry.index.array : null;
    var triCount = idx ? idx.length / 3 : n / 3;
    for (var ti = 0; ti < triCount; ti++) {
      var ia = (idx ? idx[ti * 3] : ti * 3) * 3, ib = (idx ? idx[ti * 3 + 1] : ti * 3 + 1) * 3, ic = (idx ? idx[ti * 3 + 2] : ti * 3 + 2) * 3;
      var abx = pos[ib] - pos[ia], aby = pos[ib + 1] - pos[ia + 1], abz = pos[ib + 2] - pos[ia + 2];
      var acx = pos[ic] - pos[ia], acy = pos[ic + 1] - pos[ia + 1], acz = pos[ic + 2] - pos[ia + 2];
      var cnx = aby * acz - abz * acy, cny = abz * acx - abx * acz, cnz = abx * acy - aby * acx;
      area += 0.5 * Math.sqrt(cnx * cnx + cny * cny + cnz * cnz);
    }
    return { mesh: m, explodeDir: [ex / el, ey / el, ez / el], area: area };
  });

  /* ---- the S in group coordinates: centred on x/y, scaled to ~2.15 tall, z kept so the
     front face (+0.216*scale) sits at the line anchors' z=0.21. ---- */
  var P = glbData.positions, I = glbData.indices;
  var nV = P.length / 3, nT = I.length / 3;
  var x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
  for (var v = 0; v < nV; v++) {
    var px = P[v * 3], py = P[v * 3 + 1], pz = P[v * 3 + 2];
    if (px < x0) x0 = px; if (px > x1) x1 = px;
    if (py < y0) y0 = py; if (py > y1) y1 = py;
    if (pz < z0) z0 = pz; if (pz > z1) z1 = pz;
  }
  var scx = (x0 + x1) / 2, scy = (y0 + y1) / 2;
  var S = S_TARGET_HEIGHT / (y1 - y0);
  var sCentre = [0, 0, ((z0 + z1) / 2) * S];
  var fN = faceNormals(P, I);
  var faceArea = new Float32Array(nT);
  for (var tA = 0; tA < nT; tA++) {
    var aA = I[tA * 3] * 3, bA = I[tA * 3 + 1] * 3, cA = I[tA * 3 + 2] * 3;
    var abx2 = P[bA] - P[aA], aby2 = P[bA + 1] - P[aA + 1], abz2 = P[bA + 2] - P[aA + 2];
    var acx2 = P[cA] - P[aA], acy2 = P[cA + 1] - P[aA + 1], acz2 = P[cA + 2] - P[aA + 2];
    var cnx2 = aby2 * acz2 - abz2 * acy2, cny2 = abz2 * acx2 - abx2 * acz2, cnz2 = abx2 * acy2 - aby2 * acx2;
    faceArea[tA] = 0.5 * Math.sqrt(cnx2 * cnx2 + cny2 * cny2 + cnz2 * cnz2);
  }
  var seg = segmentPieces(P, I, fN, faceArea);
  var region = seg.region, pieces = seg.pieces;
  var cN = creasedCornerNormals(P, I, fN, CREASE_ANGLE, region);

  /* Piece stats: area-weighted centroid (group coords) and explode direction
     computed like the chunk's: normalize(0.6*radial + 0.4*pieceNormal). */
  var totalArea = 0;
  pieces.forEach(function (pc) { totalArea += pc.area; });
  pieces.forEach(function (pc) {
    var pcx = 0, pcy = 0, pcz = 0;
    pc.tris.forEach(function (t) {
      var w = faceArea[t] / pc.area / 3;
      for (var k = 0; k < 3; k++) {
        var v = I[t * 3 + k];
        pcx += w * (P[v * 3] - scx) * S; pcy += w * (P[v * 3 + 1] - scy) * S; pcz += w * P[v * 3 + 2] * S;
      }
    });
    pc.centroid = [pcx, pcy, pcz];
    var prx = pcx - sCentre[0], pry = pcy - sCentre[1], prz = pcz - sCentre[2];
    var prl = Math.sqrt(prx * prx + pry * pry + prz * prz) || 1;
    var pdx = (prx / prl) * 0.6 + pc.normal[0] * 0.4, pdy = (pry / prl) * 0.6 + pc.normal[1] * 0.4, pdz = (prz / prl) * 0.6 + pc.normal[2] * 0.4;
    var pdl = Math.sqrt(pdx * pdx + pdy * pdy + pdz * pdz) || 1;
    pc.dir = [pdx / pdl, pdy / pdl, pdz / pdl];
  });

  /* Slots: the largest original meshes by area; greedy one-to-one assignment
     by explode-direction dot product (best pairs first). */
  var slotOrder = meshInfo.map(function (info, idx) { return idx; })
    .sort(function (x, y) { return meshInfo[y].area - meshInfo[x].area || x - y; })
    .slice(0, pieces.length);
  var pairs = [];
  pieces.forEach(function (pc, pi) {
    slotOrder.forEach(function (si) {
      var ed = meshInfo[si].explodeDir;
      pairs.push({ pi: pi, si: si, dot: pc.dir[0] * ed[0] + pc.dir[1] * ed[1] + pc.dir[2] * ed[2] });
    });
  });
  pairs.sort(function (x, y) { return y.dot - x.dot || x.pi - y.pi || x.si - y.si; });
  var pieceSlot = new Array(pieces.length).fill(-1), slotUsed = {};
  pairs.forEach(function (pr) {
    if (pieceSlot[pr.pi] < 0 && !slotUsed[pr.si]) { pieceSlot[pr.pi] = pr.si; slotUsed[pr.si] = true; }
  });

  /* Geometry per piece (group coords, non-indexed). Materials: each mesh keeps
     its ORIGINAL Trionn MeshPhysicalMaterial clone untouched — black glass,
     envMap = the scene CubeCamera, flash writes work exactly as in Trionn. */
  var BufGeoCtor = meshes[0].geometry.constructor;
  var BufAttrCtor = meshes[0].geometry.attributes.position.constructor;
  var pieceGeo = pieces.map(function (pc) {
    var pos = [], nrm = [];
    pc.tris.forEach(function (t) {
      for (var k = 0; k < 3; k++) {
        var v = I[t * 3 + k];
        pos.push((P[v * 3] - scx) * S, (P[v * 3 + 1] - scy) * S, P[v * 3 + 2] * S);
        var no = (t * 3 + k) * 3;
        nrm.push(cN[no], cN[no + 1], cN[no + 2]);
      }
    });
    var g = new BufGeoCtor();
    g.setAttribute('position', new BufAttrCtor(new Float32Array(pos), 3));
    g.setAttribute('normal', new BufAttrCtor(new Float32Array(nrm), 3));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  });
  meshInfo.forEach(function (info, idx) {
    var m = info.mesh;
    var pi = pieceSlot.indexOf(idx);
    if (pi >= 0) {
      if (m.geometry) m.geometry.dispose();
      m.geometry = pieceGeo[pi];
      m.visible = true;
    } else {
      /* unused slot: degenerate triangle (draws nothing, raycast hits nothing) + hidden */
      var g = new BufGeoCtor();
      g.setAttribute('position', new BufAttrCtor(new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]), 3));
      g.setAttribute('normal', new BufAttrCtor(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
      g.computeBoundingSphere(); g.computeBoundingBox();
      if (m.geometry) m.geometry.dispose();
      m.geometry = g;
      m.visible = false;
    }
  });

  /* Piece table: one-line summary always; full table behind ?debug. */
  if (window.console) {
    var shares = pieces.map(function (pc) { return 100 * pc.area / totalArea; });
    console.log('[syvok] hero pieces: ' + pieces.length + ' plates, smallest ' + Math.min.apply(null, shares).toFixed(2) + '% of surface');
    if (/[?&]debug/.test(window.location.search)) {
      console.log('[syvok] piece table:\n' + pieces.map(function (pc, pi) {
        return 'piece ' + pi + ': slot ' + pieceSlot[pi] + ', ' + pc.tris.length + ' tris, ' + shares[pi].toFixed(2) + '%';
      }).join('\n'));
    }
  }

  /* Wireframe: dihedral edges of the S into the first edge pair (Trionn's materials kept);
     the other edge objects get empty geometry. */
  var edgePos = featureEdges(P, I, fN, EDGE_ANGLE, scx, scy, S);
  edgeObjs.slice(0, 2).forEach(function (eObj) {
    var g = new BufGeoCtor();
    g.setAttribute('position', new BufAttrCtor(new Float32Array(edgePos), 3));
    if (edgePos.length) { g.computeBoundingSphere(); g.computeBoundingBox(); }
    if (eObj.geometry) eObj.geometry.dispose();
    eObj.geometry = g;
    eObj.visible = true;
  });
  for (var ei2 = 2; ei2 < edgeObjs.length; ei2++) {
    var eo2 = edgeObjs[ei2];
    var g2 = new BufGeoCtor();
    g2.setAttribute('position', new BufAttrCtor(new Float32Array([0, 0, 0, 0, 0, 0]), 3));
    if (eo2.geometry) eo2.geometry.dispose();
    eo2.geometry = g2;
    eo2.visible = true;
  }

  /* Lights: untouched. The original Trionn rig (ambient, 9 directionals, the 3
     drifting orange point lights, spark travelLights) stays exactly as built —
     the warm hot spot on the black glass is the mirror reflection of the orange
     points (metalness 1, roughness .08) plus the CubeCamera envMap. */

  /* Rotation: block the chunk's continuous spin with accessors, drive the gentle sway ourselves. */
  try {
    Object.defineProperty(group.rotation, 'x', { configurable: true, get: function () { return st.rx; }, set: function () {} });
    Object.defineProperty(group.rotation, 'y', { configurable: true, get: function () { return st.ry; }, set: function () {} });
    st.rotationReady = true;
  } catch (e) {
    st.rotationReady = false; /* fallback: driveSway assigns rotation directly */
  }
  st.baseY = group.position.y;
  var parentId = 'unknown';
  try { parentId = (renderer && renderer.domElement && renderer.domElement.parentElement) ? (renderer.domElement.parentElement.id || renderer.domElement.parentElement.className || 'no-id') : 'no-renderer'; } catch (e) {}
  if (window.console) console.log('[syvok] hero patched: ' + pieces.length + ' plates in ' + meshes.length + ' slots, ' + edgeObjs.length + ' edge objects, ' + nT + ' S triangles, ' + (edgePos.length / 6) + ' wire edges, canvas parent: ' + parentId);
  return st;
}

/* Gentle sway (not Trionn's continuous spin — a spinning S would show a mirrored back).
   Runs inside the render wrapper, idempotent and time-based. */
function driveSway(st) {
  var t = performance.now() / 1000;
  st.smx += (mouseX - st.smx) * 0.06;
  st.smy += (mouseY - st.smy) * 0.06;
  var ry = -0.35 + Math.sin(t * 0.35) * 0.12 + 0.22 * st.smx;
  var rx = 0.08 + Math.sin(t * 0.5) * 0.03 + 0.22 * st.smy;
  if (st.rotationReady) {
    st.rx = rx; st.ry = ry;
    st.group.rotation.set(rx, ry, 0);
  } else {
    st.group.rotation.x = rx;
    st.group.rotation.y = ry;
  }
  var curY = st.group.position.y;
  if (Math.abs(curY - (st.baseY + st.lastBob)) > 0.001) st.baseY = curY; /* eo() reset it (resize) */
  var bob = Math.sin(t * 0.8) * 0.03;
  st.group.position.y = st.baseY + bob;
  st.lastBob = bob;
}

/* ---------------- loader: draw the S inside the frame, like Trionn's T-mark ---------------- */
var LOADER_SVG_CLASS = 'syvok-loader-s';
var loaderDone = false;

function loaderWrap() {
  return document.querySelector('.pl-overlay-center .pl-overlay-logo-wrap');
}

function buildLoaderSvg() {
  var NS = 'http://www.w3.org/2000/svg';
  var svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', LOADER_SVG_CLASS);
  svg.setAttribute('viewBox', '0 0 100 ' + S_VB_H);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('xmlns', NS);
  svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:500;opacity:0;pointer-events:none;';
  var defs = document.createElementNS(NS, 'defs');
  var clip = document.createElementNS(NS, 'clipPath');
  clip.setAttribute('id', 'syvok-s-clip');
  var clipPath = document.createElementNS(NS, 'path');
  clipPath.setAttribute('d', S_PATH);
  clip.appendChild(clipPath); defs.appendChild(clip); svg.appendChild(defs);
  var outline = document.createElementNS(NS, 'path');
  outline.setAttribute('class', 'syvok-s-outline');
  outline.setAttribute('d', S_PATH);
  outline.setAttribute('fill', 'none');
  outline.setAttribute('stroke', '#aaa');
  outline.setAttribute('stroke-width', '1.5');
  outline.setAttribute('pathLength', '1');
  outline.setAttribute('stroke-dasharray', '1');
  outline.setAttribute('stroke-dashoffset', '1');
  svg.appendChild(outline);
  var g = document.createElementNS(NS, 'g');
  g.setAttribute('clip-path', 'url(#syvok-s-clip)');
  var rect = document.createElementNS(NS, 'rect');
  rect.setAttribute('class', 'syvok-s-fill');
  rect.setAttribute('x', '0');
  rect.setAttribute('y', String(S_VB_H));
  rect.setAttribute('width', '100');
  rect.setAttribute('height', '0');
  rect.setAttribute('fill', '#434343');
  g.appendChild(rect); svg.appendChild(g);
  return svg;
}

function ensureLoaderSvg() {
  var wrap = loaderWrap();
  if (!wrap) return null;
  var svg = wrap.querySelector('.' + LOADER_SVG_CLASS);
  if (!svg) { svg = buildLoaderSvg(); wrap.appendChild(svg); }
  return svg;
}

/* Re-inject after the hydration re-render replaces the wrap node. */
var loaderObserver = new MutationObserver(function () { if (!loaderDone) ensureLoaderSvg(); });
if (document.documentElement) loaderObserver.observe(document.documentElement, { childList: true, subtree: true });

/* Drive the loader S in sync with the frame draw:
   progress n = 1 - frame rect strokeDashoffset (0..1 over 2 s).
   Outline draws over n 0..0.55, fill wipes bottom-up over n 0.55..0.85,
   outline fades as the fill completes; at n=1 the S fades out fast, before the expansion. */
function loaderTick() {
  if (loaderDone) return;
  var wrap = loaderWrap();
  if (!wrap) { requestAnimationFrame(loaderTick); return; }
  var svg = ensureLoaderSvg();
  var rect = wrap.querySelector('.pl-border-svg rect');
  var tpaths = wrap.querySelectorAll('svg.pl-t-path');
  var outline = svg.querySelector('.syvok-s-outline');
  var fill = svg.querySelector('.syvok-s-fill');
  var center = wrap.closest('.pl-overlay-center');
  if (center && center.style.display === 'none') { loaderDone = true; return; }
  var off = rect ? rect.style.strokeDashoffset : '';
  var n = (off === '' || off === '1') ? 0 : 1 - parseFloat(off);
  if (isNaN(n)) n = 0;
  if (n >= 1) {
    /* exit: fade out fast so nothing is visible during the expansion */
    var cur = parseFloat(svg.style.opacity);
    if (isNaN(cur)) cur = 1;
    var next = Math.max(0, cur - 0.06);
    svg.style.opacity = String(next);
    if (next <= 0) {
      if (svg.parentNode) svg.parentNode.removeChild(svg);
      loaderDone = true;
      return;
    }
    requestAnimationFrame(loaderTick);
    return;
  }
  /* Mirror the T-mark flip-in while it runs (its transform is a non-final flip). */
  var a = tpaths.length > 2 ? tpaths[2] : (tpaths[0] || null);
  var flipping = a && a.style.transform && a.style.transform !== 'scale(1)' && a.style.transform !== '';
  if (flipping) {
    if (a.style.opacity !== '') svg.style.opacity = a.style.opacity;
    svg.style.transform = a.style.transform;
    svg.style.transformOrigin = '52% 52%';
  } else {
    svg.style.transform = 'none';
    if (svg.style.opacity !== '1') svg.style.opacity = '1';
  }
  if (n > 0) {
    var draw = Math.min(1, n / 0.55);
    outline.style.strokeDashoffset = String(1 - draw);
    var f = Math.max(0, Math.min(1, (n - 0.55) / 0.30));
    fill.setAttribute('y', String(S_VB_H * (1 - f)));
    fill.setAttribute('height', String(S_VB_H * f));
    outline.style.opacity = String(1 - f);
  }
  requestAnimationFrame(loaderTick);
}
requestAnimationFrame(loaderTick);

})();
