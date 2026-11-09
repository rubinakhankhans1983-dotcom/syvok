/* Syvok hero + loader patch — CLASSIC script, loaded in <head> before the chunks.
   Hooks the chunk's own three.js (r128) via window.__THREE_DEVTOOLS__, patches the
   hero scene's symbol group so Trionn's symbol becomes the Syvok S (syvok-3d-logo.glb),
   and draws the S in the loader frame. No second three.js, no importmap, no chunk edits.
   The chunk's lines, sparks, blast, intro, pin, sounds and scroll behaviour are untouched. */
(function () {
'use strict';

/* ---------------- config ---------------- */
var GLB_URL = '/syvok-3d-logo.glb';
var S_TARGET_HEIGHT = 2.15;   /* world units tall in group space (Trionn's symbol ~2.1) */
var CREASE_ANGLE = 40;        /* deg — creased-normal threshold for the S */
var EDGE_ANGLE = 30;          /* deg — dihedral threshold for the wireframe edges */
var MAT_ROUGHNESS = 0.42;
var MAT_METALNESS = 0.05;
var MAT_ENVMAP_INTENSITY = 0; /* env reflections off: the orange particles in the cube map tint the S orange at any value above 0 */
var ORANGE_SCALE = 0; /* orange point lights off: even 0.05 paints the S orange-red (pieces fly close to them) */
var FLASH_PULSE = 0.35;       /* max white emissive pulse on hover flash */
var AMBIENT_INTENSITY = 0.15;
var KEY_INTENSITY = 2.0;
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

/* Creased normals: per (triangle, corner), average the normals of adjacent faces
   whose angle to this face is below the threshold — smooth on flats, crisp at edges. */
function creasedCornerNormals(P, I, faceN, thresholdDeg) {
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

/* White material with the flash accessor trick: the chunk's per-frame flash writes
   (envMapIntensity, roughness, clearcoatRoughness, emissiveIntensity, transmission,
   opacity) must not permanently change the material. Writes to roughness / envMap /
   transmission / opacity are ignored; emissiveIntensity writes are read as a flash
   amount n=(v-0.15)/0.1 and turned into a white hover pulse. */
function makeWhiteMaterial(StandardCtor, ColorCtor, envMap) {
  var m = new StandardCtor({
    color: 0xffffff, roughness: MAT_ROUGHNESS, metalness: MAT_METALNESS,
    envMap: envMap, envMapIntensity: MAT_ENVMAP_INTENSITY,
    transparent: false, opacity: 1
  });
  m.emissive = new ColorCtor(0xffffff);
  m.side = 2; /* DoubleSide, like the original (avoids GLB winding surprises) */
  var flashN = 0;
  Object.defineProperty(m, 'roughness', { configurable: true, get: function () { return MAT_ROUGHNESS; }, set: function () {} });
  Object.defineProperty(m, 'envMapIntensity', { configurable: true, get: function () { return MAT_ENVMAP_INTENSITY; }, set: function () {} });
  Object.defineProperty(m, 'opacity', { configurable: true, get: function () { return 1; }, set: function () {} });
  Object.defineProperty(m, 'transmission', { configurable: true, get: function () { return 0; }, set: function () {} });
  Object.defineProperty(m, 'clearcoatRoughness', { configurable: true, get: function () { return 0; }, set: function () {} });
  Object.defineProperty(m, 'emissiveIntensity', {
    configurable: true,
    get: function () { return FLASH_PULSE * flashN; },
    set: function (v) { flashN = Math.max(0, Math.min(1, (v - 0.15) / 0.1)); }
  });
  return m;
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
    return { mesh: m, explodeDir: [ex / el, ey / el, ez / el] };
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
  var cN = creasedCornerNormals(P, I, fN, CREASE_ANGLE);

  /* Split the S triangles among the existing meshes by explode direction:
     v = normalize(0.6*radialDir + 0.4*faceNormal), best dot product wins. */
  var perMesh = meshInfo.map(function () { return { pos: [], nrm: [] }; });
  for (var t = 0; t < nT; t++) {
    var a = I[t * 3], b = I[t * 3 + 1], c = I[t * 3 + 2];
    var ax = (P[a * 3] - scx) * S, ay = (P[a * 3 + 1] - scy) * S, az = P[a * 3 + 2] * S;
    var bx = (P[b * 3] - scx) * S, by = (P[b * 3 + 1] - scy) * S, bz = P[b * 3 + 2] * S;
    var cx3 = (P[c * 3] - scx) * S, cy3 = (P[c * 3 + 1] - scy) * S, cz3 = P[c * 3 + 2] * S;
    var gx = (ax + bx + cx3) / 3, gy = (ay + by + cy3) / 3, gz = (az + bz + cz3) / 3;
    var fnx = fN[t * 3], fny = fN[t * 3 + 1], fnz = fN[t * 3 + 2];
    var rdx = gx - sCentre[0], rdy = gy - sCentre[1], rdz = gz - sCentre[2];
    var rl2 = Math.sqrt(rdx * rdx + rdy * rdy + rdz * rdz) || 1; rdx /= rl2; rdy /= rl2; rdz /= rl2;
    var vx = rdx * 0.6 + fnx * 0.4, vy = rdy * 0.6 + fny * 0.4, vz = rdz * 0.6 + fnz * 0.4;
    var vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1; vx /= vl; vy /= vl; vz /= vl;
    var best = 0, bestDot = -2;
    for (var mi = 0; mi < meshInfo.length; mi++) {
      var ed = meshInfo[mi].explodeDir, d = vx * ed[0] + vy * ed[1] + vz * ed[2];
      if (d > bestDot) { bestDot = d; best = mi; }
    }
    var out = perMesh[best], corners = [a, b, c], gp = [ax, ay, az, bx, by, bz, cx3, cy3, cz3];
    for (var k = 0; k < 3; k++) {
      out.pos.push(gp[k * 3], gp[k * 3 + 1], gp[k * 3 + 2]);
      var no = (t * 3 + k) * 3;
      out.nrm.push(cN[no], cN[no + 1], cN[no + 2]);
    }
  }

  /* Replace each mesh's geometry + material (constructors taken from the chunk's own objects). */
  var BufGeoCtor = meshes[0].geometry.constructor;
  var BufAttrCtor = meshes[0].geometry.attributes.position.constructor;
  var oldMat = meshes[0].material;
  var envMap = oldMat.envMap;
  var StandardCtor = Object.getPrototypeOf(oldMat.constructor.prototype).constructor;
  var ColorCtor = oldMat.emissive.constructor;
  meshInfo.forEach(function (info, idx) {
    var m = info.mesh, arr = perMesh[idx];
    var g = new BufGeoCtor();
    if (arr.pos.length) {
      g.setAttribute('position', new BufAttrCtor(new Float32Array(arr.pos), 3));
      g.setAttribute('normal', new BufAttrCtor(new Float32Array(arr.nrm), 3));
      g.computeBoundingSphere(); g.computeBoundingBox();
    } else {
      /* empty cluster: one degenerate triangle so the geometry stays valid and draws nothing */
      g.setAttribute('position', new BufAttrCtor(new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0]), 3));
      g.setAttribute('normal', new BufAttrCtor(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
      g.computeBoundingSphere(); g.computeBoundingBox();
    }
    if (m.geometry) m.geometry.dispose();
    m.geometry = g;
    var mat = makeWhiteMaterial(StandardCtor, ColorCtor, envMap);
    if (m.material && m.material.dispose) m.material.dispose();
    m.material = mat;
    m.visible = true;
  });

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

  /* Lights: one strong white key, grey fills and ambient down so shadowed faces go
     near-black, orange points kept only as a subtle warm rim. Spark travelLights untouched. */
  scene.children.forEach(function (o) {
    if (o.isAmbientLight) { o.intensity = AMBIENT_INTENSITY; return; }
    if (o.isDirectionalLight) {
      var hex = o.color ? o.color.getHex() : 0;
      o.intensity = (hex === 0xffffff) ? KEY_INTENSITY : 0;
      return;
    }
    if (o.isPointLight) {
      var hex2 = o.color ? o.color.getHex() : 0;
      if (hex2 === 0xaaccff) return; /* spark travelLight */
      o.intensity = o.intensity * ORANGE_SCALE;
    }
  });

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
  if (window.console) console.log('[syvok] hero patched: ' + meshes.length + ' pieces, ' + edgeObjs.length + ' edge objects, ' + nT + ' S triangles, ' + (edgePos.length / 6) + ' wire edges, canvas parent: ' + parentId);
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
