// Santa's Mailroom, built to the pop-up drawings (sizes in metres, from the build slides:
// wall panel 1.86 x 0.20 x 2.00, counter 1.41 x 0.50 x 0.855). Laid out as on the floorplan:
// paper rolls and basket on the left, counter in the middle, red drawers with the tree on the right.
// Rendered only when the slider moves, so it costs nothing while it sits still.
(function () {
  const RED = '#7b1e1f', RED_DARK = '#3b1213', STRIPE = '#d9544f', STRIPE_DARK = '#8e2324', DRAWER = '#d71f22', INK = '#1a1a1a';

  function canvasTex(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d'); draw(x, w, h);
    const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
  }
  function stripes(x, w, y0, y1) {
    const n = 23, sw = w / n;
    x.fillStyle = STRIPE_DARK; x.fillRect(0, y0, w, y1 - y0);
    x.fillStyle = STRIPE;
    for (let i = 0; i < n; i++) x.fillRect(i * sw + sw * 0.18, y0, sw * 0.58, y1 - y0);
  }
  function logo(x, cx, cy, s, colour) {
    // "Santa's" over "Mailroom" (stepped right, as on the artwork), then "BY TC ACOUSTIC | EST. 1966".
    // The whole block is measured and centred on (cx, cy).
    x.fillStyle = colour; x.textBaseline = 'alphabetic'; x.textAlign = 'left';
    x.font = `${s}px "Great Vibes", cursive`;
    const w1 = x.measureText("Santa's").width, w2 = x.measureText('Mailroom').width;
    const step = s * 0.8;                                       // how far "Mailroom" sits right of "Santa's"
    const left = Math.min(0, step), right = Math.max(w1, step + w2), blockW = right - left;
    const sub = 'BY  TC ACOUSTIC  |  EST. 1966', subS = s * 0.2;
    const top = -s * 0.72, bottom = s * 1.15 + subS * 0.2, blockH = bottom - top;   // from the tallest letter to the byline
    const ox = cx - blockW / 2 - left, oy = cy - blockH / 2 - top;
    x.fillText("Santa's", ox, oy - s * 0.15);
    x.fillText('Mailroom', ox + step, oy + s * 0.62);
    x.textAlign = 'center';
    x.font = `600 ${subS}px "Cormorant Garamond", Georgia, serif`;
    x.fillText(sub, cx, oy + s * 1.15);
  }
  function frame(x, l, t, r, b, lw) { x.strokeRect(l, t, r - l, b - t); }

  function build(host) {
    const W = () => host.clientWidth, H = () => Math.round(host.clientWidth * 0.82);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W(), H(), false);
    host.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, W() / H(), 0.1, 50);
    camera.position.set(0.35, 1.85, 5.6); camera.lookAt(0, 0.86, 0);
    scene.add(new THREE.AmbientLight(0xffffff, 0.78));
    const sun = new THREE.DirectionalLight(0xffffff, 0.42); sun.position.set(-2, 4, 5); scene.add(sun);

    const model = new THREE.Group(); scene.add(model);
    const rig = new THREE.Group(); rig.position.set(0.12, 0, -0.35); model.add(rig);   // turn about the middle of the set

    const lineMat = new THREE.LineBasicMaterial({ color: 0x111111 });
    const mat = (c) => new THREE.MeshLambertMaterial({ color: c });
    const texMat = (t) => new THREE.MeshLambertMaterial({ map: t });
    function edges(mesh, angle) { mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, angle || 25), lineMat)); return mesh; }
    function box(w, h, d, m, x, y, z, parent) {
      const mesh = edges(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m));
      mesh.position.set(x, y, z); (parent || rig).add(mesh); return mesh;
    }

    // Floor: the dark grey strip of the ring-shaped pop-up, curving round the escalator void.
    {
      // RingGeometry lies in XY; laid flat, its centre sits behind the wall, so the front edge bulges toward you.
      const R = 6.2, g = new THREE.RingGeometry(R - 0.4, R + 1.3, 64, 1, -Math.PI / 2 - 0.27, 0.54);
      const m = new THREE.Mesh(g, mat(0x4b4b4d)); m.rotation.x = -Math.PI / 2; m.position.set(0, 0.001, -R + 0.1);
      rig.add(m);
      const rim = new THREE.LineSegments(new THREE.EdgesGeometry(g), lineMat); m.add(rim);
    }

    // Wall panel 1.86 x 2.0 x 0.2. Front: dark red top, wooden shelf with three frames, stripes below.
    // Back: framed "Santa's Mailroom" sign over stripes. Sides and top are black.
    {
      const front = canvasTex(744, 800, (x, w, h) => {
        x.fillStyle = RED; x.fillRect(0, 0, w, h);
        stripes(x, w, h * 0.285, h);
      });
      const back = canvasTex(744, 800, (x, w, h) => {
        x.fillStyle = RED; x.fillRect(0, 0, w, h);
        stripes(x, w, h * 0.36, h);
        x.strokeStyle = '#f4e9e6'; x.lineWidth = 3; frame(x, w * 0.05, h * 0.035, w * 0.95, h * 0.33);
        logo(x, w * 0.5, h * 0.183, 92, '#fbf3f0');
      });
      const side = mat(0x262022);
      const wall = edges(new THREE.Mesh(new THREE.BoxGeometry(1.86, 2.0, 0.2),
        [side, side, side, side, texMat(front), texMat(back)]));
      wall.position.set(0, 1.0, 0); rig.add(wall);

      const shelfY = 1.47;
      box(1.34, 0.025, 0.13, mat(0xcfa77a), 0, shelfY, 0.165);
      box(1.34, 0.05, 0.012, mat(0xbf9568), 0, shelfY - 0.02, 0.233);                       // shelf lip
      const frameTex = canvasTex(64, 88, (x, w, h) => { x.fillStyle = '#111'; x.fillRect(0, 0, w, h); x.fillStyle = '#fff'; x.fillRect(5, 5, w - 10, h - 10); });
      [-0.26, 0, 0.26].forEach((fx) => {
        const f = box(0.21, 0.29, 0.025, [mat(0x111111), mat(0x111111), mat(0x111111), mat(0x111111), texMat(frameTex), mat(0x111111)], fx, shelfY + 0.158, 0.13);
        f.rotation.x = -0.05;
      });
      // little wrapped gifts at both ends of the shelf
      [[-0.55, 1], [0.48, 1]].forEach(([gx]) => {
        box(0.06, 0.075, 0.06, mat(0x2f7d4f), gx, shelfY + 0.05, 0.16);
        box(0.075, 0.1, 0.07, mat(0xd63a3a), gx + 0.075, shelfY + 0.063, 0.16);
        box(0.012, 0.101, 0.071, mat(0xffffff), gx + 0.075, shelfY + 0.063, 0.16);
      });
    }

    // Counter 1.41 x 0.855 x 0.5: deep red, restickered all round with thin white panel lines.
    {
      const cw = 1.41, ch = 0.855, cd = 0.5, cx = -0.18, cz = 0.62;
      const frontTex = canvasTex(1128, 684, (x, w, h) => {
        x.fillStyle = RED; x.fillRect(0, 0, w, h);
        x.strokeStyle = '#f3e4e1'; x.lineWidth = 3;
        frame(x, w * 0.025, h * 0.05, w * 0.975, h * 0.95);
        frame(x, w * 0.05, h * 0.08, w * 0.17, h * 0.92);
        frame(x, w * 0.2, h * 0.08, w * 0.8, h * 0.92);
        frame(x, w * 0.83, h * 0.08, w * 0.95, h * 0.92);
        logo(x, w * 0.5, h * 0.5, 118, '#fbf3f0');
      });
      const sideTex = canvasTex(400, 684, (x, w, h) => {
        x.fillStyle = RED; x.fillRect(0, 0, w, h);
        x.strokeStyle = '#f3e4e1'; x.lineWidth = 3; frame(x, w * 0.07, h * 0.06, w * 0.93, h * 0.94);
      });
      const top = mat(0x3b1314), s = texMat(sideTex);
      const counter = edges(new THREE.Mesh(new THREE.BoxGeometry(cw, ch, cd), [s, s, top, top, texMat(frontTex), s]));
      counter.position.set(cx, ch / 2, cz); rig.add(counter);

      // two black TC paper bags on the counter, back left
      const bagTex = (big) => canvasTex(200, 220, (x, w, h) => {
        x.fillStyle = '#111'; x.fillRect(0, 0, w, h);
        x.fillStyle = '#d8b46a'; x.textAlign = 'center';
        x.font = `600 ${big ? 64 : 60}px "Cormorant Garamond", Georgia, serif`; x.fillText('TC', w / 2, h * 0.42);
        x.font = '600 15px "Cormorant Garamond", Georgia, serif'; x.fillText('ACOUSTIC', w / 2, h * 0.52);
        x.fillStyle = '#6b6b6b'; x.fillRect(w * 0.15, h * 0.86, w * 0.7, 3);
      });
      const black = mat(0x141414);
      const b1 = box(0.33, 0.36, 0.17, [black, black, black, black, texMat(bagTex(true)), black], cx - 0.36, ch + 0.18, cz - 0.13);
      const b2 = box(0.2, 0.23, 0.11, [black, black, black, black, texMat(bagTex(false)), black], cx - 0.08, ch + 0.115, cz - 0.1);
      [[b1, 0.33, 0.36], [b2, 0.2, 0.23]].forEach(([b, w, h]) => {
        const handle = new THREE.Mesh(new THREE.TorusGeometry(w * 0.18, 0.006, 6, 20, Math.PI), black);
        handle.position.set(0, h / 2, 0); b.add(handle);
      });
    }

    // Red six-drawer cabinet with the small tree on top, to the right of the counter.
    {
      const dw = 0.33, dh = 0.69, dd = 0.43, dx = 0.79, dz = 0.5;
      const frontTex = canvasTex(264, 552, (x, w, h) => {
        x.fillStyle = DRAWER; x.fillRect(0, 0, w, h);
        const top = h * 0.04, bot = h * 0.97, step = (bot - top) / 6;
        for (let i = 0; i < 6; i++) {
          const y = top + i * step;
          x.strokeStyle = '#7a0d10'; x.lineWidth = 3; x.strokeRect(w * 0.05, y + 3, w * 0.9, step - 6);
          x.fillStyle = '#f5f5f5'; x.fillRect(w * 0.38, y + step * 0.3, w * 0.24, step * 0.2);   // label holder
          x.fillStyle = '#9a9a9a'; x.fillRect(w * 0.34, y + step * 0.56, w * 0.32, step * 0.08);  // handle
        }
      });
      const body = mat(0xc51b1e), fr = texMat(frontTex);
      box(dw, dh, dd, [body, body, mat(0xb3171a), body, fr, body], dx, dh / 2 + 0.04, dz);
      [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sz]) => {
        const w = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.04, 10), mat(0x222222));
        w.position.set(dx + sx * (dw / 2 - 0.03), 0.02, dz + sz * (dd / 2 - 0.03)); rig.add(w);
      });

      // tree: black stand, three green tiers, silver ribbon spiral, star
      const tx = dx, ty = dh + 0.04, tz = dz;
      const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.05, 10), mat(0x1c1c1c)); stand.position.set(tx, ty + 0.025, tz); rig.add(stand);
      const green = mat(0x2f5a33);
      [[0.15, 0.2, 0.14], [0.12, 0.17, 0.27], [0.085, 0.15, 0.38]].forEach(([r, h, y]) => {
        const c = new THREE.Mesh(new THREE.ConeGeometry(r, h, 14), green); c.position.set(tx, ty + y, tz); rig.add(c);
      });
      const pts = []; for (let i = 0; i <= 60; i++) { const t = i / 60, a = t * Math.PI * 5; const r = 0.15 * (1 - t) + 0.02; pts.push(new THREE.Vector3(tx + Math.cos(a) * r, ty + 0.08 + t * 0.4, tz + Math.sin(a) * r)); }
      const ribbon = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 120, 0.008, 5), mat(0xd9d9d9)); rig.add(ribbon);
      const starShape = new THREE.Shape(); for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2 + Math.PI / 2, r = i % 2 ? 0.02 : 0.055; const px = Math.cos(a) * r, py = Math.sin(a) * r; i ? starShape.lineTo(px, py) : starShape.moveTo(px, py); }
      const star = edges(new THREE.Mesh(new THREE.ExtrudeGeometry(starShape, { depth: 0.012, bevelEnabled: false }), mat(0xcfcfd4)));
      star.position.set(tx, ty + 0.52, tz); rig.add(star);
    }

    // Wrapping-paper rolls standing in a woven basket, left of the counter.
    {
      const bx = -1.08, bz = 0.66;
      const weave = canvasTex(256, 64, (x, w, h) => {
        x.fillStyle = '#c9a265'; x.fillRect(0, 0, w, h);
        x.strokeStyle = '#9c7640'; x.lineWidth = 2;
        for (let i = -h; i < w; i += 8) { x.beginPath(); x.moveTo(i, 0); x.lineTo(i + h, h); x.stroke(); x.beginPath(); x.moveTo(i + h, 0); x.lineTo(i, h); x.stroke(); }
      });
      weave.wrapS = THREE.RepeatWrapping; weave.repeat.set(3, 1);
      const basket = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.3, 28, 1, true), new THREE.MeshLambertMaterial({ map: weave, side: THREE.DoubleSide }));
      basket.position.set(bx, 0.15, bz); rig.add(basket);
      const rimTop = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.01, 6, 28), mat(0xa47c46)); rimTop.rotation.x = Math.PI / 2; rimTop.position.set(bx, 0.3, bz); rig.add(rimTop);
      [[0.045, 1.16, 0x8fb5da, 0.05, -0.04, 0.04], [0.04, 0.99, 0x8a1e3b, -0.04, -0.02, -0.05], [0.032, 0.8, 0x3d8a5c, -0.08, 0.06, 0.12],
       [0.04, 0.72, 0xe2c792, 0.04, 0.08, -0.06], [0.03, 0.62, 0x2f6e4a, 0.09, 0.03, 0.09]].forEach(([r, h, c, ox, oz, tilt]) => {
        const roll = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 18), mat(c));
        roll.position.set(bx + ox, h / 2 + 0.02, bz + oz); roll.rotation.z = tilt; edges(roll, 40); rig.add(roll);
      });
    }

    // Wrapped presents on the floor, front left, plus two envelopes.
    {
      const ribbonX = (b, w, h, d) => { box(w + 0.002, h + 0.002, 0.03, mat(0xffffff), 0, 0, 0, b); box(0.03, h + 0.002, d + 0.002, mat(0xffffff), 0, 0, 0, b); };
      const g1 = box(0.27, 0.24, 0.27, mat(0x2e7b4e), -1.38, 0.12, 0.98); ribbonX(g1, 0.27, 0.24, 0.27); g1.rotation.y = 0.25;
      const stripeTex = canvasTex(128, 128, (x, w, h) => { x.fillStyle = '#efe6e0'; x.fillRect(0, 0, w, h); x.fillStyle = '#8e2b3a'; for (let i = 0; i < w; i += 22) x.fillRect(i, 0, 11, h); });
      const g2 = box(0.24, 0.17, 0.2, texMat(stripeTex), -1.06, 0.085, 1.05); g2.rotation.y = -0.15;
      const g3 = box(0.15, 0.13, 0.14, mat(0xb27a4c), -1.07, 0.235, 1.05); g3.rotation.y = 0.3;
      box(0.152, 0.132, 0.02, mat(0xf3f3f3), 0, 0, 0, g3);
      const g4 = box(0.16, 0.16, 0.16, mat(0x9fcbe8), -1.22, 0.08, 1.2); ribbonX(g4, 0.16, 0.16, 0.16); g4.rotation.y = 0.5;
      const env = mat(0xbdbdbd);
      [[-0.6, 1.02, 0.5], [0.55, 0.98, -0.4]].forEach(([ex, ez, r]) => { const e = box(0.2, 0.004, 0.13, env, ex, 0.004, ez); e.rotation.y = r; });
    }

    let deg = 0;
    function render() { model.rotation.y = deg * Math.PI / 180; renderer.render(scene, camera); }
    function resize() { if (!W()) return; renderer.setSize(W(), H(), false); camera.aspect = W() / H(); camera.updateProjectionMatrix(); render(); }
    if (window.ResizeObserver) new ResizeObserver(resize).observe(host);
    render();
    return { turn(d) { deg = d; render(); } };
  }

  window.MailroomModel = {
    mount(host, slider) {
      if (host.dataset.ready) return; host.dataset.ready = '1';
      const go = () => {
        const fonts = document.fonts ? Promise.all([document.fonts.load('80px "Great Vibes"'), document.fonts.load('600 20px "Cormorant Garamond"')]).catch(() => {}) : Promise.resolve();
        fonts.then(() => {
          let m; try { m = build(host); } catch (e) { host.classList.add('fail'); return; }
          host.classList.add('on');
          slider.addEventListener('input', () => m.turn(+slider.value));
        });
      };
      if (window.THREE) return go();
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js';
      s.onload = go; s.onerror = () => host.classList.add('fail');
      document.head.appendChild(s);
    }
  };
})();
