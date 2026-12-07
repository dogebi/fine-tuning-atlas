/* 微调图谱: 카드·섹션·표를 데이터에서 생성하고, 테마/진행바/원본 대조를 붙인다. */
(() => {
  'use strict';

  const M = [
    {
      id: 'full', n: '01', name: '全参数微调', en: 'Full fine-tuning',
      formula: 'θ ← θ − η∇θ L', count: 2310, acc: 79, c: '#b4403c',
      trains: '全部权重', where: 'θ 全体', cost: '无额外开销',
      what: '把模型的每一个权重都当作可训练变量：前向 → 求梯度 → 更新。图上四个矩阵全部标红。',
      why: '效果上限最高，没有任何结构妥协；代价是每个任务都要存一份完整权重，显存要同时放下梯度与优化器状态。',
      use: '数据量大、任务与预训练分布差得远、GPU 充足时。'
    },
    {
      id: 'freeze', n: '02', name: 'Freeze 微调', en: 'Freeze tuning',
      formula: 'θ3,4 ← θ3,4 − η∇3,4 L', count: 1072, acc: 79, c: '#b4403c',
      trains: '后两层', where: 'θ3,4（前两层冻结）', cost: '无额外开销',
      what: '把前面若干层冻住（灰、带原点），只更新后面的层。图上第 3、4 个矩阵标红，前两个为灰。',
      why: '浅层学到的是通用特征，深层才是任务特征。放开后两层就能拿到大部分收益，可训练参数从 2310 降到 1072。',
      use: '任务与预训练接近、算力有限、想快速得到一个可用基线时。'
    },
    {
      id: 'lora', n: '03', name: 'LoRA', en: 'Low-Rank Adaptation',
      formula: 'W = W₀ + BA', count: 256, acc: 79, c: '#1f6f78',
      trains: '旁路低秩矩阵 A·B', where: '每个权重的旁路', cost: '可合并，无',
      what: '原权重 W₀ 冻住不动，旁边挂两个小矩阵 A、B，训练时只更新它们；前向是 W₀x + BAx。',
      why: '低秩假设：任务所需的更新落在很小的子空间里。参数降到 256，效果与全参数几乎持平；推理时把 BA 加回 W₀，零延迟。',
      use: '默认首选。风格微调、领域适配、多版本并存（每个版本一个几十 MB 的 LoRA）。'
    },
    {
      id: 'qlora', n: '04', name: 'QLoRA', en: 'Quantized LoRA',
      formula: 'W = NF4(W₀) + BA', count: 256, acc: 79, c: '#1f6f78',
      trains: '旁路低秩矩阵 A·B（基座冻结且量化）', where: '旁路 + 4-bit 基座', cost: '反量化，略慢',
      what: '把冻结的 W₀ 以 4-bit NF4 存起来，计算时临时反量化；LoRA 旁路仍用 bf16 训练。图里大矩阵变成带点的灰块。',
      why: '显存主要被冻结权重吃掉。量化后基座缩到约 1/4，单卡就能微调更大的模型，而可训练参数仍是 256。',
      use: '显存紧张（24GB 以下）、想在自己的机器上动 7B~70B 模型时。'
    },
    {
      id: 'dora', n: '05', name: 'DoRA', en: 'Weight-Decomposed Low-Rank Adaptation',
      formula: 'W = m · (W₀+BA) / ‖W₀+BA‖', count: 320, acc: 79, c: '#6b5f9e',
      trains: '方向(BA) + 大小(m)', where: '旁路 + 每列长度', cost: '可合并',
      what: '把权重拆成「大小 m」和「方向」两部分：方向用 LoRA 学，大小单独学。图里每个矩阵下方多了一排小柱，标着「长度」。',
      why: 'LoRA 把大小和方向绑在一起更新，DoRA 解开后更接近全参数微调的学习动态，参数从 256 涨到 320。',
      use: 'LoRA 效果差一口气、显存还有余量时，用来换一点精度。'
    },
    {
      id: 'adapter', n: '06', name: 'Adapter', en: 'Bottleneck Adapter',
      formula: 'h ← h + Wup f(Wdown h)', count: 168, acc: 79, c: '#c8912f',
      trains: '插入的瓶颈模块', where: '层与层之间', cost: '每层多一次前向',
      what: '在层之间插入一个小模块：先降维（Wdown）、过激活 f、再升维（Wup），残差加回主路。图里矩阵之间出现金色 X 形瓶颈。',
      why: '只训练插入的模块，参数降到 168；缺点是结构被改了，推理时多一次计算，也无法像 LoRA 那样合并回权重。',
      use: '多任务热插拔：一个底座 + 每个任务一个 adapter，切换时只换模块。'
    },
    {
      id: 'prefix', n: '07', name: 'Prefix Tuning', en: 'Prefix tuning',
      formula: 'K ← [P_K; K],  V ← [P_V; V]', count: 128, acc: 82, c: '#2f7d52',
      trains: '每层的 K/V 前缀', where: '注意力的 K、V 之前', cost: '前缀占据上下文',
      what: '在每一层注意力的 K、V 前面拼上一段可训练的前缀向量，相当于给模型一段「私有的上下文」。图里每个矩阵上方多了两个绿色小块。',
      why: '不改任何权重，只改注意力的输入；参数只有 128，原图给的答对率反而是最高的 82%。',
      use: '生成类任务、参数预算极小、希望一个底座服务多任务时。'
    },
    {
      id: 'prompt', n: '08', name: 'Prompt Tuning', en: 'Prompt tuning',
      formula: 'X ← [P; X]', count: 6, acc: 80, c: '#b04a72',
      trains: '输入前的软提示 P', where: '输入嵌入', cost: '极低',
      what: '只在输入嵌入前面拼一段可训练的软提示向量 P，模型本体完全不动。图里最左边那排粉色小块就是 P，本例只有 6 个参数。',
      why: '参数少到可以忽略，训练几分钟就能出结果；代价是表达能力有限，任务复杂时不如 LoRA。',
      use: '极低资源、快速验证、多个任务共享同一底座时。'
    }
  ];

  const $ = s => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  /* ---------- 카드 ---------- */
  const cards = $('#cards');
  M.forEach(m => {
    const a = el('a', 'card');
    a.href = '#' + m.id;
    a.style.setProperty('--c', m.c);
    a.append(el('span', 'n', m.n + ' / ' + m.en.toUpperCase()));
    a.append(el('h3', null, m.name));
    a.append(el('div', 'f', m.formula));
    const meta = el('div', 'meta');
    const s1 = el('span'), s2 = el('span'), b1 = el('b'), b2 = el('b');
    s1.textContent = '可训练 ';
    b1.textContent = String(m.count);
    s2.textContent = '答对 ';
    b2.textContent = m.acc + '%';
    s1.append(b1); s2.append(b2);
    meta.append(s1, s2);
    a.append(meta);
    cards.append(a);
  });

  /* ---------- 방식 섹션 ---------- */
  const host = $('#method-list');
  M.forEach(m => {
    const wrap = el('article', 'method');
    wrap.id = m.id;

    const fig = el('figure', 'fig');
    const img = document.createElement('img');
    img.src = `./svg/${m.id}.svg`;
    img.alt = `${m.name} 结构示意：${m.what}`;
    img.width = 760; img.height = 430;
    img.loading = 'lazy';
    fig.append(img);
    const cap = el('figcaption');
    cap.append(el('span', null, `图 ${m.n} · ${m.name} · ${m.en}`));
    const btn = el('button', 'pill', '原图对照');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', () => {
      const box = wrap.querySelector('.orig');
      const open = box.hidden;
      box.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      btn.textContent = open ? '收起原图' : '原图对照';
      if (open) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    cap.append(btn);
    fig.append(cap);

    const orig = el('div', 'orig');
    orig.hidden = true;
    const oi = document.createElement('img');
    oi.src = `./originals/p${Number(m.n)}.webp`;
    oi.alt = `原图中的 ${m.name} 面板`;
    oi.loading = 'lazy';
    orig.append(oi, el('p', null, '原图对应面板（放大 3 倍）—— 与左侧矢量图逐格对照。'));

    const body = el('div', 'body');
    body.style.setProperty('--c', m.c);
    body.append(el('span', 'num', `${m.n} / ${m.en.toUpperCase()}`));
    body.append(el('h3', null, m.name));
    body.append(el('div', 'formula', m.formula));
    body.append(el('p', null, m.what));
    const why = el('p');
    why.append(document.createTextNode('为什么有效：' + m.why));
    body.append(why);

    const kv = el('dl', 'kv');
    [['可训练', `${m.count} 个参数`], ['答对', m.acc + '%'], ['更新位置', m.where], ['推理开销', m.cost], ['什么时候用', m.use]]
      .forEach(([k, v]) => { kv.append(el('dt', null, k), el('dd', null, v)); });
    body.append(kv);

    wrap.append(fig, body, orig);
    host.append(wrap);
  });

  /* ---------- 표 ---------- */
  const tb = $('#tbody');
  M.forEach(m => {
    const tr = document.createElement('tr');
    const name = el('td');
    name.append(el('b', null, m.name));
    const upd = el('td', null, m.trains);
    const cnt = el('td', 'n');
    const bar = el('span', 'bar');
    bar.style.width = Math.max(6, Math.round(m.count / 2310 * 74)) + 'px';
    bar.style.setProperty('--c', m.c);
    cnt.append(bar, el('b', null, ' ' + m.count));
    const acc = el('td', 'n', m.acc + '%');
    tr.append(name, upd, cnt, acc, el('td', null, m.where), el('td', null, m.cost));
    tb.append(tr);
  });

  /* ---------- 테마 ---------- */
  const themeBtn = $('#theme');
  const paint = () => {
    const dark = document.documentElement.dataset.theme === 'dark';
    themeBtn.textContent = dark ? '浅色' : '深色';
    themeBtn.setAttribute('aria-pressed', String(dark));
  };
  let saved = null;
  try { saved = localStorage.getItem('ft-theme'); } catch {}
  document.documentElement.dataset.theme = saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  paint();
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('ft-theme', next); } catch {}
    paint();
  });

  /* ---------- 진행 바 + 내비 ---------- */
  const bar = $('#bar');
  const onScroll = () => {
    const h = document.documentElement.scrollHeight - innerHeight;
    bar.style.transform = `scaleX(${h > 0 ? Math.min(1, scrollY / h) : 0})`;
  };
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  const links = [...document.querySelectorAll('.top nav a')];
  const targets = links.map(a => document.querySelector(a.getAttribute('href'))).filter(Boolean);
  const io = new IntersectionObserver(es => {
    es.forEach(e => {
      if (!e.isIntersecting) return;
      links.forEach(a => a.removeAttribute('aria-current'));
      const hit = links.find(a => a.getAttribute('href') === '#' + e.target.id);
      if (hit) hit.setAttribute('aria-current', 'true');
    });
  }, { rootMargin: '-30% 0px -60% 0px' });
  targets.forEach(t => io.observe(t));

  /* ---------- 全景 뷰어: 벡터 SVG 주입 + 줌/팬 ---------- */
  (function viewer() {
    const stage = document.getElementById('v-stage');
    const canvas = document.getElementById('v-canvas');
    const label = document.getElementById('v-zoom');
    if (!stage || !canvas) return;

    const VB_W = 1640, VB_H = 1825;
    let s = 1, x = 0, y = 0, fit = 1, ready = false;

    const apply = () => {
      canvas.style.transform = `translate(${x}px, ${y}px) scale(${s})`;
      label.textContent = Math.round(s * 100) + '%';
    };
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

    const fitWidth = () => {
      const w = stage.clientWidth;
      fit = w / VB_W;
      s = fit; x = 0; y = 0;
      apply();
    };

    const fitAll = () => {
      s = Math.min(stage.clientWidth / VB_W, stage.clientHeight / VB_H);
      x = (stage.clientWidth - VB_W * s) / 2;
      y = 0;
      apply();
    };

    const zoomAt = (px, py, factor) => {
      const next = clamp(s * factor, Math.min(fit * 0.4, 0.2), 4);
      if (next === s) return;
      x = px - (px - x) * (next / s);
      y = py - (py - y) * (next / s);
      s = next;
      // 너무 멀리 스크롤되지 않게 경계
      const w = VB_W * s, h = VB_H * s;
      x = clamp(x, stage.clientWidth - w - 40, 40);
      y = clamp(y, stage.clientHeight - h - 40, 40);
      apply();
    };

    fetch('./svg/overview.svg')
      .then(r => r.text())
      .then(txt => {
        canvas.innerHTML = txt.replace(/<\?xml[^>]*>/, '');
        ready = true;
        fitWidth();
      })
      .catch(() => { canvas.innerHTML = '<p class="vloading">矢量图载入失败</p>'; });

    document.getElementById('v-in').addEventListener('click', () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.25));
    document.getElementById('v-out').addEventListener('click', () => zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.25));
    document.getElementById('v-fit').addEventListener('click', fitWidth);
    document.getElementById('v-all').addEventListener('click', fitAll);
    document.getElementById('v-100').addEventListener('click', () => {
      const cx = stage.clientWidth / 2, cy = stage.clientHeight / 2;
      const f = 1 / s;
      x = cx - (cx - x) * f; y = cy - (cy - y) * f; s = 1; apply();
    });

    stage.addEventListener('wheel', e => {
      if (!ready) return;
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.pow(1.0016, -e.deltaY));
    }, { passive: false });

    let drag = null;
    stage.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !ready) return;
      drag = { x: e.clientX, y: e.clientY, ox: x, oy: y };
      stage.classList.add('dragging');
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', e => {
      if (!drag) return;
      x = drag.ox + (e.clientX - drag.x);
      y = drag.oy + (e.clientY - drag.y);
      apply();
    });
    const endDrag = () => { drag = null; stage.classList.remove('dragging'); };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);
    stage.addEventListener('dblclick', fitWidth);

    stage.addEventListener('keydown', e => {
      const step = 24;
      if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1.2); }
      else if (e.key === '-') { e.preventDefault(); zoomAt(stage.clientWidth / 2, stage.clientHeight / 2, 1 / 1.2); }
      else if (e.key === '0') { e.preventDefault(); fitWidth(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); x += step; apply(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); x -= step; apply(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); y += step; apply(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); y -= step; apply(); }
    });

    addEventListener('resize', () => { if (ready) fitWidth(); });
  })();
})();
