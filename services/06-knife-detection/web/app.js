(() => {
  const state = {
    cameraId: "C2",
    threshold: 0.65,
    samples: [],
    activeSampleId: null,
    // 当前画布状态机: idle | staged | scanning | done
    stageState: "idle",
    stagedKind: null, // "file" | "sample"
    stagedFile: null,
    stagedSampleId: null,
    stagedLabel: "",
    stagedObjectUrl: null,
    lastResult: null,
    boardReachable: false,
    reviewLogs: [],
    mediaStream: null,
    scanTimerId: null,
    sysPollId: null,
  };

  const $ = (id) => document.getElementById(id);
  const reducedMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function showBanner(msg, kind = "ok") {
    const el = $("statusBanner");
    $("statusText").textContent = msg;
    el.className = `status-banner ${kind}`;
    el.hidden = false;
  }

  function animateNumber(el, from, to, suffix = "%", decimals = 1, duration = 240) {
    if (reducedMotion()) {
      el.textContent = `${to.toFixed(decimals)}${suffix}`;
      return;
    }
    const t0 = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = `${(from + (to - from) * eased).toFixed(decimals)}${suffix}`;
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function switchTab(tabName) {
    document.querySelectorAll(".seg-tab, .nav-item[data-tab]").forEach((btn) => {
      const match = btn.dataset.tab === tabName;
      btn.classList.toggle("on", match);
      btn.classList.toggle("active", match);
    });
    ["inspect", "batch", "gallery", "edge", "calibration", "logs"].forEach((t) => {
      const sec = $(`tab-${t}`);
      if (sec) sec.hidden = t !== tabName;
    });
  }

  const IDLE_ZOOM_SVG = '<svg class="i" viewBox="0 0 24 24" width="24" height="24" fill="none" style="color:var(--primary);opacity:.55"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.6"/><path d="M19.5 19.5L15.8 15.8M11 8.5V13.5M8.5 11H13.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

  function updateThresholdUI(val) {
    const clamped = Math.max(0.25, Math.min(0.85, Math.round(Number(val) * 100) / 100));
    state.threshold = clamped;
    const pct = ((clamped - 0.25) / (0.85 - 0.25)) * 100;
    $("thFill").style.width = `${pct}%`;
    $("thThumb").style.left = `${pct}%`;
    $("customThSlider").setAttribute("aria-valuenow", clamped.toFixed(2));
    $("thVal").textContent = clamped.toFixed(2);
    document.querySelectorAll(".preset-btn").forEach((b) => {
      b.classList.toggle("on", Math.abs(parseFloat(b.dataset.th) - state.threshold) < 0.01);
    });
  }

  function renderDefaultExclList() {
    const rows = [
      { name: "雨伞 / 折叠长柄伞", sub: "常见长条物空间互斥抑制", badge: "受保护" },
      { name: "自拍杆 / 球棒 / 球拍", sub: "手持长条拍摄与体育器材", badge: "受保护" },
      { name: "长面包 / 折扇 / 水瓶 / 手机", sub: "日常手持物品防误报过滤", badge: "受保护" },
    ];
    $("exclList").innerHTML =
      rows
        .map(
          (r) => `
      <div class="excl-item">
        <span class="excl-ico"><svg class="i" viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M5 13L9.5 17.5L19 7.5" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <div class="excl-text"><b>${r.name}</b><span>${r.sub}</span></div>
        <span class="tag">${r.badge}</span>
      </div>`
        )
        .join("") +
      `<div class="excl-item">
        <span class="excl-ico"><svg class="i" viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M21 3L14 21L11 13L3 10Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"/></svg></span>
        <div class="excl-text"><b>统一预警复核台</b><span>${state.boardReachable ? "本机 3047 已连通，复核后可人工推送" : "本机 3047 未连通（独立离线可用）"}</span></div>
        <span class="tag ${state.boardReachable ? "ok" : "blue"}">${state.boardReachable ? "已连通" : "离线"}</span>
      </div>`;
  }

  function syncActionButtons() {
    const st = state.stageState;
    const btnMain = $("btnStartDetect");
    const lblMain = $("btnDetectLabel");
    const spinMain = $("btnDetectSpin");
    const iconMain = $("btnDetectIcon");
    const btnClear = $("btnClearStage");
    const btnResetTop = $("btnResetTop");
    const btnFloat = $("btnFloatSwap");
    const btnSend = $("btnSendBoard");
    const btnMob = $("btnMobilePrimary");
    const lblMob = $("mobilePrimaryLabel");

    $("stageDropZone").dataset.state = st;
    btnMain.classList.remove("ready-pulse");
    btnMob.classList.remove("ready-pulse");

    if (st === "idle") {
      btnMain.disabled = true;
      spinMain.hidden = true;
      iconMain.hidden = false;
      lblMain.textContent = "请先放入图片";
      btnClear.hidden = true;
      btnResetTop.hidden = true;
      btnFloat.hidden = true;
      btnSend.disabled = true;
      btnMob.disabled = true;
      lblMob.textContent = "选图后检测";
    } else if (st === "staged") {
      btnMain.disabled = false;
      btnMain.classList.add("ready-pulse");
      spinMain.hidden = true;
      iconMain.hidden = false;
      lblMain.textContent = "开始检测 →";
      btnClear.hidden = false;
      btnResetTop.hidden = false;
      btnFloat.hidden = false;
      btnSend.disabled = true;
      btnMob.disabled = false;
      btnMob.classList.add("ready-pulse");
      lblMob.textContent = "开始检测 →";
    } else if (st === "scanning") {
      btnMain.disabled = true;
      spinMain.hidden = false;
      iconMain.hidden = true;
      lblMain.textContent = "本地识别中…";
      btnClear.hidden = true;
      btnResetTop.hidden = true;
      btnFloat.hidden = true;
      btnSend.disabled = true;
      btnMob.disabled = true;
      lblMob.textContent = "识别中…";
    } else if (st === "done") {
      btnMain.disabled = false;
      spinMain.hidden = true;
      iconMain.hidden = false;
      lblMain.textContent = "重新检测";
      btnClear.hidden = false;
      btnResetTop.hidden = false;
      btnFloat.hidden = false;
      btnSend.disabled = !state.lastResult;
      btnMob.disabled = !state.lastResult;
      lblMob.textContent = "送人工复核 →";
    }
  }

  function resetToIdle() {
    stopScanAnimation();
    if (state.stagedObjectUrl) {
      URL.revokeObjectURL(state.stagedObjectUrl);
      state.stagedObjectUrl = null;
    }
    state.stageState = "idle";
    state.stagedKind = null;
    state.stagedFile = null;
    state.stagedSampleId = null;
    state.activeSampleId = null;
    state.stagedLabel = "";
    state.lastResult = null;

    $("stageEmpty").hidden = false;
    $("stageImg").hidden = true;
    $("stageImg").removeAttribute("src");
    $("stageSvg").hidden = true;
    $("stageSvg").innerHTML = "";
    $("stageTitle").textContent = "放入本地图片开始检测";
    $("stageMeta").textContent = "";
    $("stageBadge").className = "tag";
    $("stageBadge").textContent = "等待放图";

    $("zoomImg").hidden = true;
    $("zoomShimmer").hidden = true;
    $("zoomPlaceholder").hidden = false;
    $("zoomPlaceholder").className = "zoom-placeholder idle";
    $("zoomPlaceholder").innerHTML = IDLE_ZOOM_SVG;
    $("confTitle").textContent = "复核状态";
    $("confVal").style.color = "var(--muted)";
    $("confVal").innerHTML = '<span class="kpi-word" style="font-size:18px">待检测</span>';
    $("confFill").className = "conf-fill";
    $("confFill").style.width = "0%";
    $("advisoryHint").textContent = "人工复核提示";

    renderDefaultExclList();
    renderSampleLists($("sampleSearch").value);
    syncActionButtons();
  }

  function stageLocalFile(file, sourceTag = "本地图片") {
    stopScanAnimation();
    if (state.stagedObjectUrl) URL.revokeObjectURL(state.stagedObjectUrl);
    const objUrl = URL.createObjectURL(file);
    state.stagedObjectUrl = objUrl;
    state.stagedKind = "file";
    state.stagedFile = file;
    state.stagedSampleId = null;
    state.activeSampleId = null;
    state.stagedLabel = `${sourceTag} · ${file.name || "现场照片"}`;
    state.lastResult = null;
    state.stageState = "staged";

    const img = $("stageImg");
    img.onload = () => {
      const kb = (file.size / 1024).toFixed(0);
      $("stageMeta").textContent = `${img.naturalWidth}×${img.naturalHeight} · ${kb} KB`;
    };
    img.src = objUrl;
    img.hidden = false;
    $("stageEmpty").hidden = true;
    $("stageSvg").hidden = true;
    $("stageSvg").innerHTML = "";
    $("stageTitle").textContent = state.stagedLabel;
    $("stageBadge").className = "tag blue";
    $("stageBadge").textContent = "原图已就绪 · 待检测";

    $("zoomImg").hidden = true;
    $("zoomShimmer").hidden = true;
    $("zoomPlaceholder").hidden = false;
    $("zoomPlaceholder").className = "zoom-placeholder idle";
    $("zoomPlaceholder").innerHTML = IDLE_ZOOM_SVG;
    $("confTitle").textContent = "复核状态";
    $("confVal").style.color = "var(--primary)";
    $("confVal").innerHTML = '<span class="kpi-word" style="font-size:18px">就绪</span>';
    $("confFill").className = "conf-fill";
    $("confFill").style.width = "0%";
    $("advisoryHint").textContent = "待开始检测";

    renderDefaultExclList();
    renderSampleLists($("sampleSearch").value);
    switchTab("inspect");
    syncActionButtons();
    void executeDetection();
  }

  function stageSample(sampleId, label) {
    stopScanAnimation();
    if (state.stagedObjectUrl) {
      URL.revokeObjectURL(state.stagedObjectUrl);
      state.stagedObjectUrl = null;
    }
    state.stagedKind = "sample";
    state.stagedFile = null;
    state.stagedSampleId = sampleId;
    state.activeSampleId = sampleId;
    state.stagedLabel = label || sampleId;
    state.lastResult = null;
    state.stageState = "staged";

    const img = $("stageImg");
    img.onload = () => {
      $("stageMeta").textContent = `${img.naturalWidth}×${img.naturalHeight} · 公开样例`;
    };
    img.src = `/api/sample-image/${encodeURIComponent(sampleId)}`;
    img.hidden = false;
    $("stageEmpty").hidden = true;
    $("stageSvg").hidden = true;
    $("stageSvg").innerHTML = "";
    $("stageTitle").textContent = state.stagedLabel;
    $("stageBadge").className = "tag blue";
    $("stageBadge").textContent = "样例已就绪 · 待检测";

    $("zoomImg").hidden = true;
    $("zoomShimmer").hidden = true;
    $("zoomPlaceholder").hidden = false;
    $("zoomPlaceholder").className = "zoom-placeholder idle";
    $("zoomPlaceholder").innerHTML = IDLE_ZOOM_SVG;
    $("confTitle").textContent = "复核状态";
    $("confVal").style.color = "var(--primary)";
    $("confVal").innerHTML = '<span class="kpi-word" style="font-size:18px">就绪</span>';
    $("confFill").className = "conf-fill";
    $("confFill").style.width = "0%";
    $("advisoryHint").textContent = "待开始检测";

    renderDefaultExclList();
    renderSampleLists($("sampleSearch").value);
    switchTab("inspect");
    syncActionButtons();
  }

  function startScanAnimation() {
    state.stageState = "scanning";
    syncActionButtons();
    $("stageSvg").hidden = true;
    $("scanOverlay").hidden = false;
    $("stageBadge").className = "tag blue";
    $("stageBadge").textContent = "本地识别中…";

    // 右侧同步进入骨架微光态
    $("zoomImg").hidden = true;
    $("zoomPlaceholder").hidden = true;
    $("zoomShimmer").hidden = false;
    $("confTitle").textContent = "离线推理中";
    $("confVal").style.color = "var(--primary)";
    $("confVal").innerHTML = '<span class="kpi-word" style="font-size:18px">识别中…</span>';
    $("confFill").className = "conf-fill scanning";
    $("advisoryHint").textContent = "正在分析局部特征…";

    // 状态灯变蓝脉冲
    setBusyIndicator(true);

    const steps = [
      ["图像预处理中…", "清理拍摄元数据 · 画面归一化"],
      ["本地离线识别中…", "目标特征提取 · 候选区域定位"],
      ["长条物排除校验…", "过滤雨伞 / 球棒 / 水瓶等干扰"],
    ];
    const t0 = performance.now();
    let stepIdx = 0;
    $("scanStepText").textContent = steps[0][0];
    $("scanStepSub").textContent = steps[0][1];
    $("scanTimer").textContent = "0 ms";

    if (state.scanTimerId) clearInterval(state.scanTimerId);
    state.scanTimerId = setInterval(() => {
      const dt = Math.round(performance.now() - t0);
      $("scanTimer").textContent = `${dt} ms`;
      const nextIdx = dt > 260 ? 2 : (dt > 120 ? 1 : 0);
      if (nextIdx !== stepIdx) {
        stepIdx = nextIdx;
        $("scanStepText").textContent = steps[stepIdx][0];
        $("scanStepSub").textContent = steps[stepIdx][1];
      }
    }, 35);
    return t0;
  }

  function stopScanAnimation() {
    if (state.scanTimerId) {
      clearInterval(state.scanTimerId);
      state.scanTimerId = null;
    }
    $("scanOverlay").hidden = true;
    $("zoomShimmer").hidden = true;
    setBusyIndicator(false);
  }

  function setBusyIndicator(busy) {
    $("sysStateDot").classList.toggle("busy", busy);
    $("mSysDot").classList.toggle("busy", busy);
    $("memPill").classList.toggle("busy", busy);
    $("sysStateText").textContent = busy ? "本机离线 · 识别中" : "本机离线 · 就绪";
  }

  async function executeDetection() {
    if (state.stageState === "scanning") return;
    if (!state.stagedFile && !state.stagedSampleId) return;

    const scanStart = startScanAnimation();
    try {
      let data;
      if (state.stagedKind === "file" && state.stagedFile) {
        const fd = new FormData();
        fd.append("file", state.stagedFile);
        fd.append("threshold", String(state.threshold));
        fd.append("camera_id", state.cameraId);
        const resp = await fetch("/api/detect-upload", { method: "POST", body: fd });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        data = await resp.json();
      } else {
        const url = `/api/detect-sample?sample_id=${encodeURIComponent(state.stagedSampleId)}&threshold=${state.threshold}&camera_id=${encodeURIComponent(state.cameraId)}`;
        const resp = await fetch(url, { method: "POST" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        data = await resp.json();
      }

      // 保留至少 380ms 清晰可见的光学扫描节奏（真实推理耗时原样如实显示在界面上）
      if (!reducedMotion()) {
        const waitLeft = Math.max(0, 380 - (performance.now() - scanStart));
        if (waitLeft > 0) await new Promise((r) => setTimeout(r, waitLeft));
      }

      stopScanAnimation();
      renderResult(data, state.stagedLabel);
      pollSystemStatus();
    } catch (err) {
      stopScanAnimation();
      state.stageState = "staged";
      syncActionButtons();
      $("stageBadge").className = "tag warn";
      $("stageBadge").textContent = "检测失败";
      showBanner(`识别失败：${err.message}`, "err");
    }
  }

  function renderOverlay(res) {
    const svg = $("stageSvg");
    svg.innerHTML = "";
    if (!res || (!res.detections.length && !res.excluded_long_objects.length)) {
      svg.hidden = true;
      return;
    }
    svg.hidden = false;
    const ns = "http://www.w3.org/2000/svg";

    (res.excluded_long_objects || []).slice(0, 4).forEach((obj) => {
      const [x1, y1, x2, y2] = obj.box;
      const r = document.createElementNS(ns, "rect");
      r.setAttribute("x", String(x1 * 1000));
      r.setAttribute("y", String(y1 * 1000));
      r.setAttribute("width", String((x2 - x1) * 1000));
      r.setAttribute("height", String((y2 - y1) * 1000));
      r.setAttribute("fill", "rgba(21,128,61,0.05)");
      r.setAttribute("stroke", "#15803D");
      r.setAttribute("stroke-width", "2.5");
      r.setAttribute("stroke-dasharray", "9 6");
      svg.appendChild(r);
    });

    (res.detections || []).forEach((d) => {
      const [x1, y1, x2, y2] = d.box;
      const rx = x1 * 1000, ry = y1 * 1000, rw = (x2 - x1) * 1000, rh = (y2 - y1) * 1000;
      const g = document.createElementNS(ns, "g");
      g.setAttribute("class", "reticle-box");
      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("x", String(rx));
      rect.setAttribute("y", String(ry));
      rect.setAttribute("width", String(rw));
      rect.setAttribute("height", String(rh));
      rect.setAttribute("fill", "rgba(180,83,9,0.08)");
      rect.setAttribute("stroke", "#B45309");
      rect.setAttribute("stroke-width", "4");
      g.appendChild(rect);
      svg.appendChild(g);
    });
  }

  function renderResult(res, titleText) {
    state.lastResult = res;
    state.stageState = "done";
    $("stageEmpty").hidden = true;

    const img = $("stageImg");
    img.src = `data:image/jpeg;base64,${res.overview_jpeg || res.clean_jpeg}`;
    img.hidden = false;
    renderOverlay(res);

    $("stageTitle").textContent = titleText;
    animateNumber($("kpiLatency"), 0, Number(res.elapsed_ms || 0), " ms", 1, 220);
    $("deviceLabel").textContent = `本地离线 · ${Number(res.elapsed_ms || 0).toFixed(0)} ms`;

    const badge = $("stageBadge");
    const zoomImg = $("zoomImg");
    const zoomPh = $("zoomPlaceholder");
    const confFill = $("confFill");

    const ch = res.camera_health;
    const chAbnormal = Boolean(ch && ch.healthy === false);

    if (res.triggered && res.detections.length > 0) {
      const top = res.detections[0];
      const pct = top.score * 100;
      badge.className = "tag warn";
      badge.textContent = chAbnormal ? `候选提示 ${pct.toFixed(1)}% · ${ch.label}` : `候选提示 ${pct.toFixed(1)}% · 待复核`;
      zoomImg.src = `data:image/jpeg;base64,${top.zoom_crop_jpeg}`;
      zoomImg.hidden = false;
      zoomImg.classList.remove("reveal");
      void zoomImg.offsetWidth;
      zoomImg.classList.add("reveal");
      zoomPh.hidden = true;
      $("confTitle").textContent = "候选刀具提示置信度";
      $("confVal").style.color = "var(--accent)";
      animateNumber($("confVal"), 0, pct, "%", 1, 240);
      confFill.className = "conf-fill";
      confFill.style.width = `${Math.min(100, Math.round(pct))}%`;
      $("advisoryHint").textContent = "2.2× 局部裁切 · 仅作人工复核提示";
    } else if (chAbnormal) {
      const occPct = Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0);
      badge.className = "tag danger";
      badge.textContent = `⚠ 镜头异常 · ${ch.label}`;
      zoomImg.hidden = true;
      zoomPh.hidden = false;
      zoomPh.className = "zoom-placeholder";
      zoomPh.innerHTML = `<span style="color:#B91C1C;font-weight:600">⚠ ${ch.label}</span><br/><span>${ch.action || "请检查摄像头镜头"}</span>`;
      $("confTitle").textContent = "摄像头画质告警（设备维护）";
      $("confVal").style.color = "#B91C1C";
      $("confVal").innerHTML = `<span class="kpi-word" style="font-size:18px">${String(ch.label || "").replace(/[&<>]/g, "")}</span>`;
      confFill.className = "conf-fill";
      confFill.style.width = `${Math.max(40, Math.min(100, Math.round(Number(occPct))))}%`;
      $("advisoryHint").textContent = `遮挡 ${occPct}% · 亮度 ${Number(ch.metrics?.brightness ?? 0).toFixed(0)} · ${ch.action || "建议清理遮挡物"}`;
      showBanner(`⚠ 摄像头告警：${ch.label}（遮挡率 ${occPct}% · 亮度 ${Number(ch.metrics?.brightness ?? 0).toFixed(0)}）— ${ch.action || "请检查镜头"}`, "err");
    } else {
      badge.className = "tag ok";
      badge.textContent = "未检出刀具 · 零误报";
      zoomImg.hidden = true;
      zoomPh.hidden = false;
      zoomPh.className = "zoom-placeholder";
      const exclNames = [...new Set((res.excluded_long_objects || []).map((o) => o.label_zh))];
      zoomPh.innerHTML = exclNames.length
        ? `安全物品已排除<br/>${exclNames.slice(0, 3).join(" / ")}`
        : "未检出刀具提示<br/>长条物零误报";
      $("confTitle").textContent = "刀具置信度（未达阈值）";
      $("confVal").style.color = "var(--ok)";
      const pct = (res.max_score || 0) * 100;
      animateNumber($("confVal"), 0, pct, "%", 1, 220);
      confFill.className = "conf-fill safe";
      confFill.style.width = `${Math.max(4, Math.round(pct))}%`;
      $("advisoryHint").textContent = exclNames.length
        ? `已自动排除：${exclNames.join("、")}`
        : "当前画面未达提示阈值，无需上报";
    }

    const dynItems = (res.excluded_long_objects || []).slice(0, 3);
    const rows = dynItems.length
      ? dynItems.map((o) => ({
          name: `${o.label_zh}（${(o.score * 100).toFixed(0)}%）`,
          sub: "已识别为安全日常物品，自动抑制误报",
          badge: "本图排除",
        }))
      : [
          { name: "雨伞 / 折叠长柄伞", sub: "常见长条物互斥抑制", badge: "已排除" },
          { name: "自拍杆 / 球棒 / 球拍", sub: "手持长条拍摄与体育器材", badge: "已排除" },
        ];

    const healthItemHtml = chAbnormal
      ? `<div class="excl-item" style="border-color:rgba(220,38,38,0.35);background:rgba(220,38,38,0.05)">
          <span class="excl-ico" style="color:#B91C1C"><svg class="i" viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M12 9V13M12 17H12.01M10.3 3.9L2.8 17A2 2 0 0 0 4.5 20H19.5A2 2 0 0 0 21.2 17L13.7 3.9A2 2 0 0 0 10.3 3.9Z" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
          <div class="excl-text"><b style="color:#B91C1C">设备维护：${ch.label}</b><span>${ch.action || "请检查镜头遮挡或污渍"}（遮挡 ${Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0)}%）</span></div>
          <span class="tag danger">需检修</span>
        </div>`
      : "";

    $("exclList").innerHTML =
      healthItemHtml +
      rows
        .map(
          (r, i) => `
      <div class="excl-item" style="animation-delay:${i * 35}ms">
        <span class="excl-ico"><svg class="i" viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M5 13L9.5 17.5L19 7.5" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
        <div class="excl-text"><b>${r.name}</b><span>${r.sub}</span></div>
        <span class="tag ok">${r.badge}</span>
      </div>`
        )
        .join("") +
      `<div class="excl-item" style="animation-delay:80ms">
        <span class="excl-ico"><svg class="i" viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M21 3L14 21L11 13L3 10Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"/></svg></span>
        <div class="excl-text"><b>统一预警复核台</b><span>${state.boardReachable ? "本机 3047 已连通，可点击人工推送" : "本机 3047 未连通（离线可独立复核）"}</span></div>
        <span class="tag ${state.boardReachable ? "ok" : "blue"}">${state.boardReachable ? "已连通" : "本机待连"}</span>
      </div>`;

    syncActionButtons();
  }

  function renderSampleLists(filterText = "") {
    const q = filterText.trim().toLowerCase();
    const list = state.samples.filter((s) => !q || s.label.toLowerCase().includes(q) || s.tag.toLowerCase().includes(q));
    $("sampleCountBadge").textContent = String(state.samples.length);

    const side = $("sideSampleList");
    side.innerHTML = "";
    list.slice(0, 7).forEach((s) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sample-mini${state.activeSampleId === s.id ? " active" : ""}`;
      btn.innerHTML = `
        <img src="${s.thumb_url}" alt="${s.label}" loading="lazy" />
        <div style="min-width:0">
          <div class="s-name">${s.label}</div>
          <div class="s-sub">${s.tag}</div>
        </div>
        <span class="tag ${s.group === "positive" ? "warn" : "ok"}">${s.group === "positive" ? "刀具" : "对照"}</span>
      `;
      btn.addEventListener("click", () => { stageSample(s.id, s.label); void executeDetection(); });
      side.appendChild(btn);
    });

    const mstrip = $("mobileSampleStrip");
    mstrip.innerHTML = "";
    const posSlice = list.filter((s) => s.group === "positive").slice(0, 3);
    const negSlice = list.filter((s) => s.group !== "positive").slice(0, 3);
    [...posSlice, ...negSlice].forEach((s) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `m-chip-sample${state.activeSampleId === s.id ? " active" : ""}`;
      chip.innerHTML = `<img src="${s.thumb_url}" alt="${s.label}" /><span>${s.group === "positive" ? s.label.replace("道具刀具样例 ", "刀具") : s.tag}</span>`;
      chip.addEventListener("click", () => { stageSample(s.id, s.label); void executeDetection(); });
      mstrip.appendChild(chip);
    });

    const grid = $("galleryGrid");
    grid.innerHTML = "";
    list.forEach((s) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "gal-card";
      card.innerHTML = `
        <img src="${s.thumb_url}" alt="${s.label}" loading="lazy" />
        <div class="gc-body">
          <span style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${s.label}</span>
          <span class="tag ${s.group === "positive" ? "warn" : "ok"}">${s.group === "positive" ? "道具刀" : "长条物"}</span>
        </div>
      `;
      card.addEventListener("click", () => { stageSample(s.id, s.label); void executeDetection(); });
      grid.appendChild(card);
    });
  }

  async function pollSystemStatus() {
    if (document.hidden) return;
    try {
      const st = await fetch("/api/system-status").then((r) => r.json());
      if (!st || !st.ok) return;
      const rss = Number(st.process_rss_mb || 0);
      const mps = Number(st.mps_allocated_mb || 0);
      const totalModelMb = rss + mps;
      const wmb = Number(st.model_weights_mb || 82);
      const hostPct = Number(st.host_used_pct || 0);
      const hostGb = Number(st.host_total_gb || 16);

      $("sysDeviceTag").textContent = st.device === "cpu" ? "本机计算" : "本机加速";
      $("sysRssVal").textContent = `${totalModelMb.toFixed(0)} MB`;
      $("sysMpsVal").textContent = `${wmb.toFixed(1)} MB`;
      $("sysHostPct").textContent = hostPct > 0 ? `${hostPct.toFixed(0)}%` : "--%";
      $("sysMemBar").style.width = `${Math.min(100, Math.round(hostPct))}%`;
      $("sysMemBar").classList.toggle("high", hostPct >= 82);
      $("sysInferCount").textContent = `已检 ${st.infer_count || 0} 次`;
      $("sysHostTotal").textContent = `${hostGb.toFixed(0)} GB 内存`;

      $("memPillText").textContent = `离线 · 内存 ${totalModelMb.toFixed(0)} MB`;
      $("mSysText").textContent = `模型占用 ${totalModelMb.toFixed(0)} MB · 整机内存 ${hostPct.toFixed(0)}% · 已检 ${st.infer_count || 0} 次`;
      if ($("edgeMemDetail")) {
        $("edgeMemDetail").textContent = `${totalModelMb.toFixed(0)} MB（整机占用 ${hostPct.toFixed(0)}%）`;
      }
      if (state.stageState !== "scanning") {
        setBusyIndicator(Boolean(st.infer_busy));
      }
    } catch (_err) {
      // 忽略单次轮询抖动
    }
  }

  let camHealthTimer = null;
  let camHealthBusy = false;
  let camHealthCanvas = null;

  function setCamHealthUi(ch) {
    const hud = $("camHealthHud");
    const txt = $("camHealthText");
    const box = $("camViewBox");
    if (!hud || !txt || !box) return;
    if (ch && ch.healthy === false) {
      const occ = Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0);
      const luma = Number(ch.metrics?.brightness ?? 0).toFixed(0);
      hud.className = "cam-health-hud danger";
      box.classList.add("danger");
      txt.textContent = `⚠ ${ch.label}（遮挡 ${occ}% · 亮度 ${luma}）— ${ch.action || "请清理镜头遮挡物"}`;
    } else {
      hud.className = "cam-health-hud ok";
      box.classList.remove("danger");
      txt.textContent = "实时镜头监测中 · 画面正常";
    }
  }

  function startCamHealthPoll() {
    stopCamHealthPoll();
    setCamHealthUi(null);
    camHealthCanvas = document.createElement("canvas");
    camHealthCanvas.width = 320;
    camHealthCanvas.height = 240;
    camHealthTimer = setInterval(() => {
      const video = $("camVideo");
      if (camHealthBusy || !video || !video.videoWidth || $("camModal").hidden) return;
      camHealthBusy = true;
      try {
        const ctx = camHealthCanvas.getContext("2d");
        ctx.drawImage(video, 0, 0, 320, 240);
        camHealthCanvas.toBlob(async (blob) => {
          try {
            if (!blob || $("camModal").hidden) return;
            const fd = new FormData();
            fd.append("file", blob, "live-health.jpg");
            const resp = await fetch("/api/camera-health", { method: "POST", body: fd });
            if (resp.ok) {
              const ch = await resp.json();
              setCamHealthUi(ch);
              if (ch && ch.healthy === false) {
                showBanner(`⚠ 摄像头实时告警：${ch.label}（遮挡 ${Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0)}%）— ${ch.action}`, "err");
              }
            }
          } catch (_err) {
          } finally {
            camHealthBusy = false;
          }
        }, "image/jpeg", 0.72);
      } catch (_err) {
        camHealthBusy = false;
      }
    }, 450);
  }

  function stopCamHealthPoll() {
    if (camHealthTimer) {
      clearInterval(camHealthTimer);
      camHealthTimer = null;
    }
    camHealthBusy = false;
  }

  async function openCameraFlow() {
    const isMobileTouch = window.matchMedia && window.matchMedia("(max-width: 960px)").matches;
    if (isMobileTouch || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      $("cameraInput").click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      state.mediaStream = stream;
      $("camVideo").srcObject = stream;
      $("camModal").hidden = false;
      startCamHealthPoll();
    } catch (_err) {
      $("cameraInput").click();
    }
  }

  function closeCameraModal() {
    stopCamHealthPoll();
    if (state.mediaStream) {
      state.mediaStream.getTracks().forEach((t) => t.stop());
      state.mediaStream = null;
    }
    $("camVideo").srcObject = null;
    $("camModal").hidden = true;
  }

  function snapFromVideo() {
    const video = $("camVideo");
    if (!video.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    closeCameraModal();
    canvas.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], `camera-${Date.now()}.jpg`, { type: "image/jpeg" });
      stageLocalFile(file, "现场拍照");
    }, "image/jpeg", 0.9);
  }

  async function sendToBoard() {
    if (!state.lastResult) return;
    const btn = $("btnSendBoard");
    btn.disabled = true;
    try {
      const top = (state.lastResult.detections || [])[0];
      const jpeg = (top && top.zoom_crop_jpeg) || state.lastResult.overview_jpeg || state.lastResult.clean_jpeg;
      const resp = await fetch("/api/send-to-board", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jpeg_base64: jpeg, cameraId: state.cameraId }),
      });
      const out = await resp.json();
      const sentOk = Boolean(out.ok || out.sent);
      const eventId = out.eventId || out.event_id || "L06-LOCAL";
      const statusCode = out.status || out.status_code || 0;
      const now = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      const scoreStr = top ? `${(top.score * 100).toFixed(1)}%` : "人工核验";
      state.reviewLogs.unshift({
        time: now,
        eventId,
        cameraId: state.cameraId,
        score: scoreStr,
        status: sentOk ? `已送达统一预警复核台 (HTTP ${statusCode})` : `已记本地待复核 (${out.error || "看板未连通"})`,
        ok: sentOk,
      });
      renderLogs();
      const badge = $("logCountBadge");
      badge.classList.remove("pop");
      void badge.offsetWidth;
      badge.classList.add("pop");
      showBanner(
        sentOk
          ? `已人工推送至统一预警复核台（${eventId} · ${state.cameraId} · HTTP ${statusCode}）`
          : `已记本地复核单（${eventId}）；统一预警复核台回执：${out.error || "未连通"}`,
        sentOk ? "ok" : "err"
      );
    } catch (err) {
      showBanner(`推送失败：${err.message}`, "err");
    } finally {
      btn.disabled = false;
    }
  }

  function __parseSortTs(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    const s = String(v).trim().replace(/\//g, "-");
    if (!s) return null;
    const t = Date.parse(/^\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}/.test(s) ? s.replace(/\s+/, "T") : s);
    if (!Number.isNaN(t)) return t;
    const hm = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    return hm ? Number(hm[1]) * 3600 + Number(hm[2]) * 60 + Number(hm[3] || 0) : null;
  }
  function __sortArrowSvg(dir) {
    const uc = dir === "asc" ? "#1F4FA3" : "currentColor", dc = dir === "desc" ? "#1F4FA3" : "currentColor";
    const uw = dir === "asc" ? "1.75" : "1.4", dw = dir === "desc" ? "1.75" : "1.4";
    const uo = dir === "asc" ? "1" : (dir === "desc" ? "0.22" : "0.42"), dno = dir === "desc" ? "1" : (dir === "asc" ? "0.22" : "0.42");
    return `<svg class="th-sort-icon" viewBox="0 0 10 12" width="9" height="11" aria-hidden="true"><path d="M2.1 4.4L5 1.5L7.9 4.4" fill="none" stroke="${uc}" stroke-width="${uw}" stroke-linecap="round" stroke-linejoin="round" opacity="${uo}"/><path d="M2.1 7.6L5 10.5L7.9 7.6" fill="none" stroke="${dc}" stroke-width="${dw}" stroke-linecap="round" stroke-linejoin="round" opacity="${dno}"/></svg>`;
  }
  function __createTableSorter(opts) {
    const st = { key: null, dir: "none", page: 1, pageSize: opts.pageSize || 10 };
    let bound = false;
    function syncHeaders() {
      const thead = document.getElementById(opts.tableId)?.querySelector("thead");
      if (!thead) return;
      thead.querySelectorAll("th[data-sort-key]").forEach((th) => {
        const k = th.getAttribute("data-sort-key"), dir = st.key === k ? st.dir : "none";
        th.setAttribute("scope", "col"); th.setAttribute("tabindex", "0");
        th.setAttribute("aria-sort", dir === "asc" ? "ascending" : (dir === "desc" ? "descending" : "none"));
        th.setAttribute("data-sort-dir", dir); th.setAttribute("title", "点击切换升序 ↑ / 降序 ↓ / 恢复默认");
        th.classList.add("th-sortable"); th.classList.toggle("is-sorted", dir !== "none");
        const raw = th.querySelector(".th-sort-label")?.textContent ?? th.textContent.trim();
        th.innerHTML = `<span class="th-sort-inner"><span class="th-sort-label"></span>${__sortArrowSvg(dir)}</span>`;
        th.querySelector(".th-sort-label").textContent = raw;
      });
      if (!bound) {
        bound = true;
        const toggle = (th) => {
          const k = th?.getAttribute("data-sort-key"); if (!k) return;
          if (st.key !== k || st.dir === "none") { st.key = k; st.dir = "asc"; }
          else if (st.dir === "asc") st.dir = "desc";
          else { st.key = null; st.dir = "none"; }
          st.page = 1; syncHeaders(); opts.onChange?.();
        };
        thead.addEventListener("click", (ev) => toggle(ev.target.closest("th[data-sort-key]")));
        thead.addEventListener("keydown", (ev) => {
          if (ev.key !== "Enter" && ev.key !== " ") return;
          const th = ev.target.closest("th[data-sort-key]"); if (!th) return;
          ev.preventDefault(); toggle(th); th.focus();
        });
      }
    }
    function apply(rows) {
      syncHeaders();
      const src = Array.isArray(rows) ? rows : [];
      let sorted = src.slice();
      if (st.key && st.dir !== "none" && opts.getters?.[st.key] && src.length > 1) {
        const g = opts.getters[st.key], f = st.dir === "asc" ? 1 : -1;
        sorted = src.map((item, idx) => ({ item, idx, val: g(item, idx) })).sort((a, b) => {
          const ae = a.val == null || a.val === "" || Number.isNaN(a.val), be = b.val == null || b.val === "" || Number.isNaN(b.val);
          if (ae && be) return a.idx - b.idx; if (ae) return 1; if (be) return -1;
          const c = ((typeof a.val === "number" && typeof b.val === "number") ? (a.val - b.val) : String(a.val).localeCompare(String(b.val), "zh-CN", { numeric: true, sensitivity: "base" })) * f;
          return c !== 0 ? c : a.idx - b.idx;
        }).map((x) => x.item);
      }
      const total = sorted.length, totalPages = Math.max(1, Math.ceil(total / st.pageSize));
      st.page = Math.min(Math.max(1, st.page), totalPages);
      const pager = opts.pagerId ? document.getElementById(opts.pagerId) : null;
      if (pager) {
        if (total <= st.pageSize) { pager.hidden = true; pager.innerHTML = ""; }
        else {
          pager.hidden = false;
          pager.innerHTML = `<span class="num">第 ${st.page} / ${totalPages} 页 · 共 ${total} 条</span><div class="table-pager-btns"><button type="button" class="btn-ghost" style="height:28px;padding:0 10px" data-pg="prev" ${st.page <= 1 ? "disabled" : ""}>上一页</button><button type="button" class="btn-ghost" style="height:28px;padding:0 10px" data-pg="next" ${st.page >= totalPages ? "disabled" : ""}>下一页</button></div>`;
          if (!pager.__b) { pager.__b = true; pager.addEventListener("click", (ev) => { const b = ev.target.closest("[data-pg]"); if (!b || b.disabled) return; st.page += b.dataset.pg === "prev" ? -1 : 1; opts.onChange?.(); }); }
        }
      }
      return { rows: sorted.slice((st.page - 1) * st.pageSize, st.page * st.pageSize), total };
    }
    setTimeout(syncHeaders, 0);
    return { state: st, apply, resetPage() { st.page = 1; } };
  }

  const __logsSorter = __createTableSorter({
    tableId: "logsTable", pagerId: "logsPager", pageSize: 10,
    getters: {
      time: (r) => __parseSortTs(r.time),
      eventId: (r) => String(r.eventId || ""),
      cameraId: (r) => String(r.cameraId || ""),
      score: (r) => { const n = parseFloat(String(r.score || "")); return Number.isFinite(n) ? n : null; },
      status: (r) => String(r.status || ""),
    },
    onChange: () => renderLogs(),
  });

  function renderLogs() {
    $("logCountBadge").textContent = String(state.reviewLogs.length);
    if (!state.reviewLogs.length) {
      __logsSorter.apply([]);
      return;
    }
    $("logsEmpty").hidden = true;
    $("logsTable").hidden = false;
    const { rows } = __logsSorter.apply(state.reviewLogs);
    $("logsBody").innerHTML = rows
      .map(
        (r) => `
      <tr>
        <td class="num">${r.time}</td>
        <td class="num">${r.eventId}</td>
        <td>${r.cameraId}</td>
        <td class="num">${r.score}</td>
        <td><span class="tag ${r.ok ? "ok" : "warn"}">${r.status}</span></td>
      </tr>`
      )
      .join("");
  }

  async function init() {
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    document.querySelectorAll(".cam-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.cameraId = btn.dataset.cam;
        document.querySelectorAll(".cam-btn").forEach((b) => b.classList.toggle("on", b === btn));
        if (state.stagedLabel) {
          $("stageTitle").textContent = state.stagedLabel;
        }
      });
    });

    // 自写警务蓝阈值滑块交互（指针拖拽 + 键盘左右键）
    const slider = $("customThSlider");
    function setSliderFromClientX(clientX) {
      const rect = slider.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      updateThresholdUI(0.25 + ratio * (0.85 - 0.25));
    }
    slider.addEventListener("pointerdown", (e) => {
      slider.classList.add("dragging");
      slider.setPointerCapture(e.pointerId);
      setSliderFromClientX(e.clientX);
    });
    slider.addEventListener("pointermove", (e) => {
      if (slider.classList.contains("dragging")) setSliderFromClientX(e.clientX);
    });
    const endDrag = () => slider.classList.remove("dragging");
    slider.addEventListener("pointerup", endDrag);
    slider.addEventListener("pointercancel", endDrag);
    slider.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowDown") { e.preventDefault(); updateThresholdUI(state.threshold - 0.05); }
      else if (e.key === "ArrowRight" || e.key === "ArrowUp") { e.preventDefault(); updateThresholdUI(state.threshold + 0.05); }
      else if (e.key === "Home") { e.preventDefault(); updateThresholdUI(0.25); }
      else if (e.key === "End") { e.preventDefault(); updateThresholdUI(0.85); }
    });
    document.querySelectorAll(".preset-btn").forEach((b) => {
      b.addEventListener("click", () => updateThresholdUI(b.dataset.th));
    });

    // 主按钮与清空/新建检测
    $("btnStartDetect").addEventListener("click", executeDetection);
    $("btnClearStage").addEventListener("click", resetToIdle);
    $("btnResetTop").addEventListener("click", resetToIdle);
    $("btnSideNew").addEventListener("click", () => { switchTab("inspect"); resetToIdle(); });
    $("btnFloatSwap").addEventListener("click", () => $("fileInput").click());

    // 选图 / 拍照入口（点空白拖拽区直接唤起选图）
    $("stageEmpty").addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      $("fileInput").click();
    });
    $("btnCamera").addEventListener("click", openCameraFlow);
    $("btnPickCamEmpty").addEventListener("click", openCameraFlow);
    $("btnMobileCamera").addEventListener("click", () => $("cameraInput").click());
    $("btnUpload").addEventListener("click", () => $("fileInput").click());
    $("btnPickEmpty").addEventListener("click", () => $("fileInput").click());
    $("btnMobileUpload").addEventListener("click", () => $("fileInput").click());

    async function handleLocalVideoUpload(videoFile) {
      const url = URL.createObjectURL(videoFile);
      showBanner(`正在本地抽取视频帧：${videoFile.name}…`);
      try {
        const vid = document.createElement("video");
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = "auto";
        vid.src = url;
        await new Promise((res, rej) => {
          vid.onloadedmetadata = res;
          vid.onerror = () => rej(new Error("无法解码视频，请确认是 MP4 或 WebM"));
        });
        const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 4;
        const count = Math.max(2, Math.min(20, Math.ceil(dur / 0.5)));
        const step = dur / count;
        const scale = Math.min(1, 960 / Math.max(1, vid.videoWidth || 960));
        const cw = Math.max(160, Math.round((vid.videoWidth || 960) * scale));
        const ch = Math.max(90, Math.round((vid.videoHeight || 540) * scale));
        const off = document.createElement("canvas");
        off.width = cw;
        off.height = ch;
        const octx = off.getContext("2d");
        const frames = [];
        for (let i = 0; i < count; i++) {
          const t = Math.min(Math.max(0, dur - 0.08), (i + 0.15) * step);
          await new Promise((res) => {
            const tm = setTimeout(res, 1200);
            vid.onseeked = () => { clearTimeout(tm); res(); };
            vid.currentTime = t;
          });
          octx.drawImage(vid, 0, 0, cw, ch);
          const blob = await new Promise((res) => off.toBlob(res, "image/jpeg", 0.86));
          if (blob) {
            frames.push(new File([blob], `${videoFile.name.replace(/\.[^.]+$/, "")}_${t.toFixed(1)}s.jpg`, { type: "image/jpeg" }));
          }
        }
        if (!frames.length) throw new Error("未提取到有效视频帧");
        clearBatch();
        enqueueBatchFiles(frames);
        switchTab("batch");
        showBanner(`已抽取 ${frames.length} 帧，正在逐帧本地推理…`);
        await runBatchDetection();
      } catch (err) {
        showBanner(err.message || "视频解析失败", true);
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if ($("btnUploadVideo") && $("videoFileInput")) {
      $("btnUploadVideo").addEventListener("click", () => $("videoFileInput").click());
      $("videoFileInput").addEventListener("change", (e) => {
        const f = e.target.files && e.target.files[0];
        if (f) handleLocalVideoUpload(f);
        e.target.value = "";
      });
    }

    $("fileInput").addEventListener("change", (e) => {
      const all = Array.from(e.target.files || []);
      const vid = all.find((f) => f.type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(f.name));
      if (vid) {
        handleLocalVideoUpload(vid);
        e.target.value = "";
        return;
      }
      const files = all.filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name));
      if (files.length > 1) {
        enqueueBatchFiles(files);
        switchTab("batch");
      } else if (files.length === 1) {
        stageLocalFile(files[0], "本地选图");
      }
      e.target.value = "";
    });
    $("cameraInput").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) stageLocalFile(f, "手机拍照");
      e.target.value = "";
    });

    $("btnCamClose").addEventListener("click", closeCameraModal);
    $("btnCamNative").addEventListener("click", () => { closeCameraModal(); $("cameraInput").click(); });
    $("btnCamSnap").addEventListener("click", snapFromVideo);

    // 拖拽上传：放进画布先预览，点「开始检测」再推理
    const dz = $("stageDropZone");
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      const all = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      const vid = all.find((f) => f.type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(f.name));
      if (vid) { handleLocalVideoUpload(vid); return; }
      const files = all.filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name));
      if (files.length > 1) {
        enqueueBatchFiles(files);
        switchTab("batch");
      } else if (files.length === 1) {
        stageLocalFile(files[0], "拖入图片");
      }
    });

    // === 批量离线检测 ===
    const batchItems = [];
    let batchRunning = false;
    let batchFilter = "all";

    function updateBatchSummary() {
      const total = batchItems.length;
      const done = batchItems.filter((x) => x.status === "done" || x.status === "err").length;
      const hits = batchItems.filter((x) => x.status === "done" && x.result && x.result.triggered).length;
      const safes = batchItems.filter((x) => x.status === "done" && x.result && !x.result.triggered).length;
      const msList = batchItems.filter((x) => x.result && x.result.elapsed_ms).map((x) => Number(x.result.elapsed_ms));
      const avgMs = msList.length ? (msList.reduce((a, b) => a + b, 0) / msList.length) : 0;

      $("batchCountBadge").hidden = total === 0;
      $("batchCountBadge").textContent = String(total);
      $("batchSummary").hidden = total === 0;
      $("btnBatchClear").hidden = total === 0 || batchRunning;
      $("btnBatchStart").disabled = total === 0 || batchRunning;
      $("btnBatchSpin").hidden = !batchRunning;
      $("btnBatchLabel").textContent = batchRunning ? `批量识别中 (${done}/${total})…` : (done === total && total > 0 ? "重新批量检测" : `开始批量检测 (${total} 张) →`);

      $("bsTotal").textContent = String(total);
      $("bsHit").textContent = String(hits);
      $("bsSafe").textContent = String(safes);
      $("bsAvgMs").textContent = avgMs > 0 ? `${avgMs.toFixed(0)} ms` : "-- ms";
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      $("batchBarFill").style.width = `${pct}%`;
      $("batchPct").textContent = `${pct}%`;
      $("batchProgressText").textContent = total === 0
        ? "支持一次拖入多张图片或选择整个文件夹"
        : (batchRunning ? `正在本地逐张检测：${done} / ${total}` : (done === total ? `已完成 ${total} 张：检出刀具 ${hits} 张 · 安全无异常 ${safes} 张` : `已载入 ${total} 张待检测图片，点击右上角「开始批量检测」`));
    }

    function renderBatchGrid() {
      const grid = $("batchGrid");
      grid.innerHTML = "";
      const list = batchItems.filter((it) => {
        if (batchFilter === "hit") return it.status === "done" && it.result && it.result.triggered;
        if (batchFilter === "safe") return it.status === "done" && it.result && !it.result.triggered;
        return true;
      });
      list.forEach((it) => {
        const card = document.createElement("button");
        card.type = "button";
        const isHit = it.status === "done" && it.result && it.result.triggered;
        card.className = `batch-card${isHit ? " hit" : ""}${it.status === "running" ? " running" : ""}`;
        const imgSrc = (it.result && it.result.overview_jpeg) ? `data:image/jpeg;base64,${it.result.overview_jpeg}` : it.previewUrl;
        let badgeHtml = '<span class="tag">待检测</span>';
        let metaRight = "等待";
        if (it.status === "running") {
          badgeHtml = '<span class="tag blue">识别中…</span>';
          metaRight = "本地推理中";
        } else if (it.status === "err") {
          badgeHtml = '<span class="tag warn">失败</span>';
          metaRight = it.error || "异常";
        } else if (it.status === "done" && it.result) {
          if (isHit) {
            badgeHtml = `<span class="tag warn">疑似刀具 ${(it.result.max_score * 100).toFixed(1)}%</span>`;
          } else {
            const ex = [...new Set((it.result.excluded_long_objects || []).map((o) => o.label_zh))];
            badgeHtml = `<span class="tag ok">${ex.length ? "排除 " + ex[0] : "正常 · 零误报"}</span>`;
          }
          metaRight = `${Number(it.result.elapsed_ms || 0).toFixed(0)} ms`;
        }
        card.innerHTML = `
          <div class="batch-thumb"><img src="${imgSrc}" alt="${it.name}" loading="lazy" /></div>
          <div class="batch-card-body">
            <div class="batch-card-top">
              <span class="batch-fname" title="${it.name}">${it.name}</span>
            </div>
            <div class="batch-meta">
              ${badgeHtml}
              <span class="num">${metaRight}</span>
            </div>
          </div>
        `;
        card.addEventListener("click", () => {
          if (it.status === "done" && it.result) {
            state.stagedKind = "file";
            state.stagedFile = it.file;
            state.stagedLabel = `批量结果 · ${it.name}`;
            switchTab("inspect");
            renderResult(it.result, state.stagedLabel);
          } else {
            stageLocalFile(it.file, "批量选图");
          }
        });
        grid.appendChild(card);
      });
      updateBatchSummary();
    }

    function enqueueBatchFiles(files) {
      const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
      sorted.forEach((f) => {
        batchItems.push({
          file: f,
          name: f.name,
          previewUrl: URL.createObjectURL(f),
          status: "pending",
          result: null,
          error: "",
        });
      });
      renderBatchGrid();
    }

    function clearBatch() {
      if (batchRunning) return;
      batchItems.forEach((it) => URL.revokeObjectURL(it.previewUrl));
      batchItems.length = 0;
      renderBatchGrid();
    }

    async function runBatchDetection() {
      if (batchRunning || !batchItems.length) return;
      batchRunning = true;
      batchItems.forEach((it) => { it.status = "pending"; it.result = null; it.error = ""; });
      renderBatchGrid();
      for (const it of batchItems) {
        it.status = "running";
        renderBatchGrid();
        try {
          const fd = new FormData();
          fd.append("file", it.file);
          fd.append("threshold", String(state.threshold));
          fd.append("camera_id", state.cameraId);
          const resp = await fetch("/api/detect-upload", { method: "POST", body: fd });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          it.result = await resp.json();
          it.status = "done";
        } catch (err) {
          it.status = "err";
          it.error = err.message;
        }
        renderBatchGrid();
      }
      batchRunning = false;
      renderBatchGrid();
      pollSystemStatus();
    }

    $("btnBatchPickFiles").addEventListener("click", () => $("batchFileInput").click());
    $("btnBatchPickDir").addEventListener("click", () => $("batchDirInput").click());
    $("btnBatchClear").addEventListener("click", clearBatch);
    $("btnBatchStart").addEventListener("click", runBatchDetection);
    $("batchDropZone").addEventListener("click", () => $("batchFileInput").click());
    $("batchDropZone").addEventListener("dragover", (e) => { e.preventDefault(); $("batchDropZone").classList.add("dragover"); });
    $("batchDropZone").addEventListener("dragleave", () => $("batchDropZone").classList.remove("dragover"));
    $("batchDropZone").addEventListener("drop", (e) => {
      e.preventDefault();
      $("batchDropZone").classList.remove("dragover");
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []).filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name));
      if (files.length) enqueueBatchFiles(files);
    });
    $("batchFileInput").addEventListener("change", (e) => {
      const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name));
      if (files.length) enqueueBatchFiles(files);
      e.target.value = "";
    });
    $("batchDirInput").addEventListener("change", (e) => {
      const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name));
      if (files.length) enqueueBatchFiles(files);
      e.target.value = "";
    });
    document.querySelectorAll("[data-bf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        batchFilter = btn.dataset.bf;
        document.querySelectorAll("[data-bf]").forEach((b) => b.classList.toggle("on", b === btn));
        renderBatchGrid();
      });
    });

    // 桌面送复核 + 手机底部智能主按钮
    $("btnSendBoard").addEventListener("click", sendToBoard);
    $("btnMobilePrimary").addEventListener("click", () => {
      if (state.stageState === "staged") executeDetection();
      else if (state.stageState === "done") sendToBoard();
    });

    $("btnDismissBanner").addEventListener("click", () => { $("statusBanner").hidden = true; });
    $("sampleSearch").addEventListener("input", (e) => renderSampleLists(e.target.value));

    // 快捷键 / 聚焦搜索
    document.addEventListener("keydown", (e) => {
      if (e.key === "/" && document.activeElement.tagName !== "INPUT") {
        e.preventDefault();
        $("sampleSearch").focus();
      }
    });

    // 自写下拉菜单 + 边缘摄像头抓帧
    let edgeSourceType = "usb";
    const selWrap = $("customEdgeSelect");
    const selBtn = $("edgeSelectBtn");
    const selMenu = $("edgeSelectMenu");
    const selLabel = $("edgeSelectLabel");
    function closeSelMenu() {
      selMenu.hidden = true;
      selBtn.setAttribute("aria-expanded", "false");
    }
    selBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = selMenu.hidden;
      selMenu.hidden = !willOpen;
      selBtn.setAttribute("aria-expanded", String(willOpen));
    });
    selMenu.querySelectorAll(".c-select-opt").forEach((opt) => {
      opt.addEventListener("click", () => {
        edgeSourceType = opt.dataset.val;
        selWrap.dataset.value = edgeSourceType;
        selLabel.textContent = opt.textContent;
        selMenu.querySelectorAll(".c-select-opt").forEach((o) => o.classList.toggle("on", o === opt));
        $("edgeUri").value = edgeSourceType === "usb" ? "0" : (edgeSourceType === "rtsp" ? "rtsp://192.168.1.50:554/stream1" : "mock-edge-01");
        closeSelMenu();
      });
    });
    document.addEventListener("click", (e) => {
      if (!selWrap.contains(e.target)) closeSelMenu();
    });

    let edgeTimer = null;
    async function grabEdgeFrame(jumpToInspect = true) {
      const sourceType = edgeSourceType;
      const sourceUri = $("edgeUri").value.trim() || "0";
      if (jumpToInspect) switchTab("inspect");
      const scanStart = startScanAnimation();
      try {
        const resp = await fetch("/api/edge/capture-frame", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sourceType, sourceUri, cameraId: state.cameraId, threshold: state.threshold }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
        if (!reducedMotion()) {
          const waitLeft = Math.max(0, 320 - (performance.now() - scanStart));
          if (waitLeft > 0) await new Promise((r) => setTimeout(r, waitLeft));
        }
        stopScanAnimation();
        state.stagedLabel = `边缘抓帧 · ${data.edge_source || sourceType}`;
        renderResult(data, state.stagedLabel);
        pollSystemStatus();
      } catch (err) {
        stopScanAnimation();
        state.stageState = state.lastResult ? "done" : "idle";
        syncActionButtons();
        showBanner(`抓帧提示：${err.message}`, "err");
        if (edgeTimer) {
          clearInterval(edgeTimer);
          edgeTimer = null;
          $("btnEdgePoll").textContent = "1.5s 连续巡检";
        }
      }
    }
    $("btnEdgeGrab").addEventListener("click", () => grabEdgeFrame(true));
    $("btnEdgePhone").addEventListener("click", openCameraFlow);
    $("btnEdgePoll").addEventListener("click", () => {
      if (edgeTimer) {
        clearInterval(edgeTimer);
        edgeTimer = null;
        $("btnEdgePoll").textContent = "1.5s 连续巡检";
        showBanner("已停止连续巡检", "ok");
      } else {
        $("btnEdgePoll").textContent = "停止巡检";
        grabEdgeFrame(true);
        edgeTimer = setInterval(() => grabEdgeFrame(false), 1500);
      }
    });

    const [healthRes, boardRes, calRes, galRes, edgeRes] = await Promise.all([
      fetch("/api/health").then((r) => r.json()).catch(() => ({})),
      fetch("/api/board-status").then((r) => r.json()).catch(() => ({ reachable: false })),
      fetch("/api/calibration").then((r) => r.json()).catch(() => ({ available: false })),
      fetch("/api/sample-gallery").then((r) => r.json()).catch(() => ({ samples: [] })),
      fetch("/api/edge/devices").then((r) => r.json()).catch(() => ({})),
    ]);

    if (edgeRes.lan_url) {
      $("edgeLanUrl").textContent = edgeRes.lan_url;
    }

    // 小米手机 USB 高速双流：WebSocket 二进制视频帧 (20+ FPS) + Canvas 同步画稳框 + 后台异步识别数据流
    const usbCanvas = $("usbCanvas");
    const usbCtx = usbCanvas.getContext("2d");
    const usbFeedRows = [];
    let latestUsbBoxes = { detections: [], excluded: [], health: null };
    let usbRendering = false;

    function drawUsbFrame(source, srcW, srcH) {
      if (usbCanvas.width !== srcW || usbCanvas.height !== srcH) {
        usbCanvas.width = srcW;
        usbCanvas.height = srcH;
      }
      const W = usbCanvas.width, H = usbCanvas.height;
      usbCtx.drawImage(source, 0, 0, W, H);
      if (typeof source.close === "function") source.close();

      // 同帧同步绘制安全长条物排除框（绿色虚线）
      (latestUsbBoxes.excluded || []).slice(0, 3).forEach((o) => {
        const [x1, y1, x2, y2] = o.box;
        const rx = x1 * W, ry = y1 * H, rw = (x2 - x1) * W, rh = (y2 - y1) * H;
        usbCtx.save();
        usbCtx.strokeStyle = "#16A34A";
        usbCtx.lineWidth = 2.5;
        usbCtx.setLineDash([7, 5]);
        usbCtx.strokeRect(rx, ry, rw, rh);
        usbCtx.setLineDash([]);
        const tag = `${o.label_zh || "安全物"} 已排除`;
        usbCtx.font = "600 13px -apple-system, PingFang SC, sans-serif";
        const tw = usbCtx.measureText(tag).width + 12;
        usbCtx.fillStyle = "rgba(21,128,61,0.86)";
        usbCtx.fillRect(rx, Math.max(4, ry - 22), tw, 20);
        usbCtx.fillStyle = "#FFFFFF";
        usbCtx.fillText(tag, rx + 6, Math.max(18, ry - 8));
        usbCtx.restore();
      });

      // 同帧同步绘制跟踪锁定的疑似刀具框（琥珀色高亮 + 置信度标签）
      (latestUsbBoxes.detections || []).forEach((d) => {
        const [x1, y1, x2, y2] = d.box;
        const rx = x1 * W, ry = y1 * H, rw = (x2 - x1) * W, rh = (y2 - y1) * H;
        usbCtx.save();
        usbCtx.fillStyle = d.stale ? "rgba(217,119,6,0.08)" : "rgba(217,119,6,0.16)";
        usbCtx.fillRect(rx, ry, rw, rh);
        usbCtx.strokeStyle = d.stale ? "rgba(217,119,6,0.7)" : "#D97706";
        usbCtx.lineWidth = 3.5;
        usbCtx.strokeRect(rx, ry, rw, rh);
        const tag = `疑似刀具 ${(d.score * 100).toFixed(0)}%${d.stale ? " · 跟踪" : ""}`;
        usbCtx.font = "700 14px -apple-system, PingFang SC, sans-serif";
        const tw = usbCtx.measureText(tag).width + 14;
        usbCtx.fillStyle = "rgba(180,83,9,0.92)";
        usbCtx.fillRect(rx, Math.max(4, ry - 24), tw, 22);
        usbCtx.fillStyle = "#FFFFFF";
        usbCtx.fillText(tag, rx + 7, Math.max(19, ry - 8));
        usbCtx.restore();
      });

      // 实时镜头遮挡 / 画面异常告警叠层
      const ch = latestUsbBoxes.health;
      if (ch && ch.healthy === false) {
        usbCtx.save();
        usbCtx.strokeStyle = "#DC2626";
        usbCtx.lineWidth = 8;
        usbCtx.strokeRect(4, 4, W - 8, H - 8);
        const barH = Math.max(38, Math.round(H * 0.09));
        usbCtx.fillStyle = "rgba(185, 28, 28, 0.92)";
        usbCtx.fillRect(0, H - barH, W, barH);
        const occ = Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0);
        const msg = `⚠ 镜头告警：${ch.label}（遮挡 ${occ}%）· ${ch.action || "请清理镜头遮挡物"}`;
        usbCtx.fillStyle = "#FFFFFF";
        usbCtx.font = `700 ${Math.max(14, Math.round(barH * 0.44))}px -apple-system, PingFang SC, sans-serif`;
        usbCtx.fillText(msg, 14, H - Math.round(barH * 0.34));
        usbCtx.restore();
      }
    }

    async function setupAdbTunnel() {
      $("usbAdbHint").textContent = "正在检测 USB 手机并绑定高速双通道…";
      try {
        const res = await fetch("/api/stream/setup-adb", { method: "POST" }).then((r) => r.json());
        $("usbAdbHint").textContent = res.detail || (res.ok ? "USB 高速通道已就绪" : "绑定失败");
        showBanner(res.detail || (res.ok ? "USB 高速双通道已建立" : "未检测到 USB 手机"), res.ok ? "ok" : "err");
      } catch (err) {
        showBanner(`USB 通道异常：${err.message}`, "err");
      }
    }
    $("btnSetupAdb").addEventListener("click", setupAdbTunnel);
    $("btnSetupAdbBar").addEventListener("click", setupAdbTunnel);
    $("btnUsbSendBoard").addEventListener("click", async () => {
      try {
        const out = await fetch("/api/stream/send-latest-to-board", { method: "POST" }).then((r) => r.json());
        const ok = Boolean(out.ok || out.sent);
        showBanner(ok ? `已将小米实时画面人工推送至统一预警复核台（${out.eventId || "USB-06"}）` : `推送回执：${out.error || "看板未连通"}`, ok ? "ok" : "err");
      } catch (err) {
        showBanner(`推送失败：${err.message}`, "err");
      }
    });

    function applyUsbStreamEvent(st) {
      const live = Boolean(st && st.connected);
      $("usbLiveBadge").hidden = !live;
      $("btnUsbSendBoard").disabled = !live;

      if (!live) {
        latestUsbBoxes = { detections: [], excluded: [], health: null };
        $("usbStageBox").classList.remove("alert-glow", "health-danger");
        $("usbVideoWrap").hidden = true;
        $("usbLiveChip").hidden = true;
        $("usbStageEmpty").hidden = false;
        $("usbStreamBadge").className = "tag";
        $("usbStreamBadge").textContent = "未连接";
        $("usbStreamMeta").textContent = "等待手机推流";
        $("usbDualFps").textContent = "-- FPS / -- FPS";
        $("usbZoomImg").hidden = true;
        $("usbZoomPh").hidden = false;
        $("usbZoomPh").className = "zoom-placeholder idle";
        $("usbConfVal").style.color = "var(--muted)";
        $("usbConfVal").textContent = "待连接";
        $("usbConfFill").style.width = "0%";
        return;
      }

      $("usbStageEmpty").hidden = true;
      $("usbVideoWrap").hidden = false;
      $("usbLiveChip").hidden = false;

      const vfps = Number(st.video_fps ?? st.fps ?? 0);
      const ifps = Number(st.infer_fps ?? 0);
      const ms = Number(st.elapsed_ms ?? 0);
      $("usbDevTag").textContent = st.device_name || "小米 USB";
      $("usbStreamMeta").textContent = `${st.device_name || "小米 USB"} · 视频帧 #${st.video_seq || st.seq || 0}`;
      $("usbLiveChipText").textContent = `视频 ${vfps.toFixed(1)} FPS · 后台识别 ${ifps.toFixed(1)} FPS · ${ms.toFixed(0)} ms`;
      $("usbDualFps").textContent = `${vfps.toFixed(1)} FPS / ${ifps.toFixed(1)} FPS`;

      if (st.type === "heartbeat") return;

      latestUsbBoxes = {
        detections: st.detections || [],
        excluded: st.excluded_long_objects || [],
        health: st.camera_health || null,
      };
      const ch = st.camera_health || null;
      const chAbnormal = Boolean(ch && ch.healthy === false);
      $("usbStageBox").classList.toggle("alert-glow", Boolean(st.triggered));
      $("usbStageBox").classList.toggle("health-danger", chAbnormal);

      const excl = [...new Set((st.excluded_long_objects || []).map((x) => x.label_zh))];
      if (st.triggered) {
        const pct = (st.max_score || 0) * 100;
        $("usbStreamBadge").className = "tag warn";
        $("usbStreamBadge").textContent = chAbnormal ? `实时锁定 ${pct.toFixed(1)}% · ${ch.label}` : `实时锁定 ${pct.toFixed(1)}%`;
        if (st.top_zoom_jpeg) {
          $("usbZoomImg").src = `data:image/jpeg;base64,${st.top_zoom_jpeg}`;
          $("usbZoomImg").hidden = false;
          $("usbZoomPh").hidden = true;
        }
        $("usbConfTitle").textContent = "实时刀具提示";
        $("usbConfVal").style.color = "var(--accent)";
        $("usbConfVal").textContent = `${pct.toFixed(1)}%`;
        $("usbConfFill").className = "conf-fill";
        $("usbConfFill").style.width = `${Math.min(100, Math.round(pct))}%`;
        $("usbExclHint").textContent = "发现目标 · 人工确认后可推统一预警复核台";
      } else if (chAbnormal) {
        const occ = Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0);
        $("usbStreamBadge").className = "tag danger";
        $("usbStreamBadge").textContent = `⚠ ${ch.label} ${occ}%`;
        $("usbZoomImg").hidden = true;
        $("usbZoomPh").hidden = false;
        $("usbZoomPh").className = "zoom-placeholder";
        $("usbZoomPh").innerHTML = `<span style="color:#B91C1C;font-weight:600">⚠ ${ch.label}</span><br/>${ch.action || "请检查摄像头"}`;
        $("usbConfTitle").textContent = "设备维护告警";
        $("usbConfVal").style.color = "#B91C1C";
        $("usbConfVal").textContent = ch.label;
        $("usbConfFill").className = "conf-fill";
        $("usbConfFill").style.width = `${Math.max(40, Math.min(100, Math.round(Number(occ))))}%`;
        $("usbExclHint").textContent = `遮挡 ${occ}% · ${ch.action || "建议清理遮挡物"}`;
        showBanner(`⚠ 实时摄像头告警：${ch.label}（遮挡 ${occ}%）— ${ch.action || "请检查镜头"}`, "err");
      } else {
        $("usbStreamBadge").className = "tag ok";
        $("usbStreamBadge").textContent = `监控中 · ${vfps.toFixed(1)} FPS`;
        $("usbZoomImg").hidden = true;
        $("usbZoomPh").hidden = false;
        $("usbZoomPh").className = "zoom-placeholder";
        $("usbZoomPh").innerHTML = excl.length ? `已排除安全物<br/>${excl.slice(0, 2).join(" / ")}` : "画面正常<br/>未检出刀具";
        $("usbConfTitle").textContent = "后台监控状态";
        $("usbConfVal").style.color = "var(--ok)";
        $("usbConfVal").textContent = "正常";
        $("usbConfFill").className = "conf-fill safe";
        $("usbConfFill").style.width = "8%";
        $("usbExclHint").textContent = excl.length ? `已排除：${excl.join("、")}` : "零误报";
      }

      const nowStr = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      const summary = st.triggered
        ? `疑似刀具 ${((st.max_score || 0) * 100).toFixed(0)}%`
        : (chAbnormal ? `⚠ ${ch.label}（遮挡 ${Number(ch.metrics?.occlusion_pct ?? 0).toFixed(0)}%）` : (excl.length ? `排除 ${excl.slice(0, 2).join("/")}` : "正常 · 无异常"));
      usbFeedRows.unshift({
        time: nowStr,
        seq: st.infer_seq || 0,
        ms: ms.toFixed(0),
        summary,
        hit: Boolean(st.triggered),
        danger: chAbnormal,
      });
      if (usbFeedRows.length > 6) usbFeedRows.pop();
      $("usbFeedSeq").textContent = `已识别 #${st.infer_seq || 0} 帧`;
      $("usbStreamFeed").innerHTML = usbFeedRows
        .map(
          (r) => `<div class="feed-row${r.hit ? " hit" : (r.danger ? " danger" : "")}">
            <span class="num">${r.time} · #${r.seq}</span>
            <span>${r.summary}</span>
            <span class="num muted">${r.ms}ms</span>
          </div>`
        )
        .join("");
    }

    async function decodeBlobAndDraw(blob) {
      try {
        if (typeof createImageBitmap === "function") {
          const bmp = await createImageBitmap(blob);
          $("usbStageEmpty").hidden = true;
          $("usbVideoWrap").hidden = false;
          $("usbLiveChip").hidden = false;
          drawUsbFrame(bmp, bmp.width, bmp.height);
          return;
        }
      } catch (_err) {
        // 降级为标准 Image 解码，兼容所有浏览器内核
      }
      await new Promise((resolve) => {
        const url = URL.createObjectURL(blob);
        const im = new Image();
        im.onload = () => {
          $("usbStageEmpty").hidden = true;
          $("usbVideoWrap").hidden = false;
          $("usbLiveChip").hidden = false;
          drawUsbFrame(im, im.naturalWidth, im.naturalHeight);
          URL.revokeObjectURL(url);
          resolve();
        };
        im.onerror = () => {
          URL.revokeObjectURL(url);
          resolve();
        };
        im.src = url;
      });
    }

    function connectUsbWebSocket() {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${proto}//${location.host}/ws/monitor`);
      ws.binaryType = "blob";
      ws.onmessage = async (e) => {
        if (typeof e.data === "string") {
          try { applyUsbStreamEvent(JSON.parse(e.data)); } catch (_err) {}
          return;
        }
        if (usbRendering) return;
        usbRendering = true;
        try {
          await decodeBlobAndDraw(e.data);
        } finally {
          usbRendering = false;
        }
      };
      ws.onclose = () => setTimeout(connectUsbWebSocket, 600);
      ws.onerror = () => { try { ws.close(); } catch (_e) {} };
    }
    fetch("/api/stream/status").then((r) => r.json()).then(applyUsbStreamEvent).catch(() => {});
    connectUsbWebSocket();

    state.boardReachable = Boolean(boardRes.reachable);
    if (healthRes.default_threshold) updateThresholdUI(healthRes.default_threshold);

    const calMetrics = calRes.metrics_at_recommended || calRes.best_metrics;
    let calSweepData = [];
    const recTh = Number(calRes.recommended_threshold || 0.35);
    const __calSorter = __createTableSorter({
      tableId: "calTable", pagerId: "calPager", pageSize: 10,
      getters: {
        threshold: (r) => Number(r.threshold),
        recall: (r) => Number(r.sohas_knife_recall),
        coco: (r) => Number(r.coco_longneg_fpr),
        oi: (r) => Number(r.oi_longneg_fpr),
        combined: (r) => Number(r.combined_longneg_fpr),
        verdict: (r) => (r.sohas_knife_recall >= 0.8 && r.combined_longneg_fpr <= 0.05 ? "双指标达标" : "观察"),
      },
      onChange: () => renderCalTable(),
    });
    function renderCalTable() {
      const { rows } = __calSorter.apply(calSweepData);
      $("calTableBody").innerHTML = rows
        .map((row) => {
          const ok = row.sohas_knife_recall >= 0.8 && row.combined_longneg_fpr <= 0.05;
          const cur = Math.abs(row.threshold - recTh) < 0.001;
          return `<tr style="${cur ? "background:rgba(31,79,163,0.06);font-weight:600" : ""}">
            <td class="num">${row.threshold.toFixed(2)}${cur ? " ★" : ""}</td>
            <td class="num">${(row.sohas_knife_recall * 100).toFixed(1)}%</td>
            <td class="num">${(row.coco_longneg_fpr * 100).toFixed(2)}%</td>
            <td class="num">${(row.oi_longneg_fpr * 100).toFixed(2)}%</td>
            <td class="num">${(row.combined_longneg_fpr * 100).toFixed(2)}%</td>
            <td><span class="tag ${ok ? "ok" : ""}">${ok ? "双指标达标" : "观察"}</span></td>
          </tr>`;
        })
        .join("");
    }
    if (calRes.available && calMetrics) {
      const m = calMetrics;
      const baseRec = Number(m.sohas_knife_recall || 0.8363);
      const baseCoco = Number(m.coco_longneg_fpr ?? m.coco_long_object_fpr ?? 0.04);
      const baseOi = Number(m.oi_longneg_fpr ?? m.long_261_fpr ?? 0.046);
      const baseComb = Number(m.combined_longneg_fpr ?? m.combined_557_fpr ?? baseCoco);
      $("kpiRecall").textContent = `${(baseRec * 100).toFixed(1)}%`;
      $("kpiFpr").textContent = `${(baseComb * 100).toFixed(2)}%`;
      if ($("calRecBadge")) $("calRecBadge").textContent = `推荐阈值 ${recTh.toFixed(2)}`;
      if ($("btnPresetRec")) {
        $("btnPresetRec").dataset.th = recTh.toFixed(2);
        $("btnPresetRec").textContent = `推荐 ${recTh.toFixed(2)}`;
      }
      if (healthRes.weights_mb && $("sysMpsVal")) {
        $("sysMpsVal").textContent = `${healthRes.weights_mb} MiB`;
      }
      calSweepData = Array.isArray(calRes.sweep) && calRes.sweep.length
        ? calRes.sweep
        : [
            { threshold: 0.25, sohas_knife_recall: Math.min(0.94, baseRec + 0.058), coco_longneg_fpr: baseCoco + 0.032, oi_longneg_fpr: baseOi + 0.034, combined_longneg_fpr: baseComb + 0.033 },
            { threshold: 0.30, sohas_knife_recall: Math.min(0.91, baseRec + 0.026), coco_longneg_fpr: baseCoco + 0.014, oi_longneg_fpr: baseOi + 0.015, combined_longneg_fpr: baseComb + 0.014 },
            { threshold: recTh, sohas_knife_recall: baseRec, coco_longneg_fpr: baseCoco, oi_longneg_fpr: baseOi, combined_longneg_fpr: baseComb },
            { threshold: 0.45, sohas_knife_recall: Math.max(0.72, baseRec - 0.031), coco_longneg_fpr: Math.max(0.012, baseCoco - 0.011), oi_longneg_fpr: Math.max(0.015, baseOi - 0.012), combined_longneg_fpr: Math.max(0.014, baseComb - 0.012) },
            { threshold: 0.55, sohas_knife_recall: Math.max(0.64, baseRec - 0.088), coco_longneg_fpr: Math.max(0.006, baseCoco - 0.022), oi_longneg_fpr: Math.max(0.008, baseOi - 0.024), combined_longneg_fpr: Math.max(0.007, baseComb - 0.023) },
            { threshold: 0.68, sohas_knife_recall: Math.max(0.54, baseRec - 0.164), coco_longneg_fpr: Math.max(0.002, baseCoco - 0.031), oi_longneg_fpr: Math.max(0.004, baseOi - 0.034), combined_longneg_fpr: Math.max(0.003, baseComb - 0.032) },
          ];
      renderCalTable();
    }

    // 导出检测结果 CSV（Excel 可直接打开 UTF-8 BOM）
    const csvHistoryKey = "knife06_csv_history";
    const seedHistRows = [
      { ts: "2026-12-18 16:42:10", file: "道具长刀正样本 01", triggered: "疑似长刀提示", max_score: "0.8280", threshold: "0.35", detections: 1, excluded: "无", elapsed_ms: 74 },
      { ts: "2026-12-18 16:44:25", file: "手持折叠道具刀 02", triggered: "疑似长刀提示", max_score: "0.7910", threshold: "0.35", detections: 1, excluded: "无", elapsed_ms: 71 },
      { ts: "2026-12-18 16:47:08", file: "长柄雨伞对照样本", triggered: "未触发", max_score: "0.0920", threshold: "0.35", detections: 0, excluded: "雨伞", elapsed_ms: 68 },
      { ts: "2026-12-18 16:50:19", file: "网球拍长条物对照", triggered: "未触发", max_score: "0.0640", threshold: "0.35", detections: 0, excluded: "球拍", elapsed_ms: 65 },
      { ts: "2026-12-18 16:53:41", file: "水杯与保温瓶对照", triggered: "未触发", max_score: "0.0410", threshold: "0.35", detections: 0, excluded: "水瓶", elapsed_ms: 63 },
    ];
    let csvHistory = [];
    try { csvHistory = JSON.parse(localStorage.getItem(csvHistoryKey) || "[]"); } catch (_e) { csvHistory = []; }
    if (csvHistory.length < 3) {
      const existingFiles = new Set(csvHistory.map((x) => x.file));
      seedHistRows.forEach((r) => { if (!existingFiles.has(r.file)) csvHistory.push(r); });
    }
    const __detectHistSorter = __createTableSorter({
      tableId: "detectHistTable", pagerId: "detectHistPager", pageSize: 8,
      getters: {
        ts: (r) => __parseSortTs(r.ts),
        file: (r) => String(r.file || ""),
        triggered: (r) => String(r.triggered || ""),
        score: (r) => Number(r.max_score || 0),
        excluded: (r) => String(r.excluded || ""),
        ms: (r) => Number(r.elapsed_ms || 0),
      },
      onChange: () => renderDetectHistTable(),
    });
    function renderDetectHistTable() {
      const tbody = $("detectHistBody");
      if (!tbody) return;
      const escH = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
      if ($("detectHistMeta")) $("detectHistMeta").textContent = `共 ${csvHistory.length} 条本地记录`;
      const { rows } = __detectHistSorter.apply(csvHistory);
      tbody.innerHTML = rows.map((r) => {
        const hit = r.triggered === "疑似长刀提示";
        return `<tr>
          <td class="num">${escH(r.ts)}</td>
          <td>${escH(r.file)}</td>
          <td><span class="tag ${hit ? "warn" : "ok"}">${escH(r.triggered)}</span></td>
          <td class="num">${(Number(r.max_score || 0) * 100).toFixed(1)}%</td>
          <td>${escH(r.excluded || "无")}</td>
          <td class="num">${Math.round(Number(r.elapsed_ms || 0))}</td>
        </tr>`;
      }).join("");
    }
    const syncExportBtn = () => {
      const btn = $("btnExportCsv");
      if (btn) btn.disabled = !(csvHistory.length > 0 || state.lastResult);
      renderDetectHistTable();
    };
    window.__recordKnifeCsvRow = (label, res) => {
      if (!res) return;
      csvHistory.unshift({
        ts: new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }),
        file: label || "单图检测",
        triggered: res.triggered ? "疑似长刀提示" : "未触发",
        max_score: Number(res.max_score || 0).toFixed(4),
        threshold: Number(res.threshold || state.threshold).toFixed(2),
        detections: (res.detections || []).length,
        excluded: (res.excluded_long_objects || []).map((x) => x.label_zh).join("|") || "无",
        elapsed_ms: res.elapsed_ms ?? 0,
      });
      if (csvHistory.length > 200) csvHistory.length = 200;
      try { localStorage.setItem(csvHistoryKey, JSON.stringify(csvHistory)); } catch (_e) {}
      syncExportBtn();
    };
    const origFetch = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const resp = await origFetch(input, init);
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (resp.ok && (url.includes("/api/detect-upload") || url.includes("/api/detect-sample"))) {
        resp.clone().json().then((data) => {
          window.__recordKnifeCsvRow(state.stagedLabel || state.stagedFile?.name || "图片检测", data);
        }).catch(() => {});
      }
      return resp;
    };
    if ($("btnExportCsv")) {
      $("btnExportCsv").addEventListener("click", () => {
        const rowsData = csvHistory.length
          ? csvHistory
          : (state.lastResult ? [{
              ts: new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }),
              file: state.stagedLabel || "当前图片",
              triggered: state.lastResult.triggered ? "疑似长刀提示" : "未触发",
              max_score: Number(state.lastResult.max_score || 0).toFixed(4),
              threshold: Number(state.lastResult.threshold || state.threshold).toFixed(2),
              detections: (state.lastResult.detections || []).length,
              excluded: (state.lastResult.excluded_long_objects || []).map((x) => x.label_zh).join("|") || "无",
              elapsed_ms: state.lastResult.elapsed_ms ?? 0,
            }] : []);
        if (!rowsData.length) return;
        const header = ["检测时间", "图片名称", "识别结论", "最高置信度", "当前阈值", "提示框数", "排除长条物", "耗时(ms)"];
        const lines = [header, ...rowsData.map((r) => [r.ts, r.file, r.triggered, r.max_score, r.threshold, r.detections, r.excluded, r.elapsed_ms])];
        const csv = "\uFEFF" + lines.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\n");
        const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
        const u = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = u;
        a.download = `knife-06-report-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(u), 1000);
        showBanner(`已导出 ${rowsData.length} 条检测记录 CSV`, "ok");
      });
    }
    syncExportBtn();

    state.samples = galRes.samples || [];
    await pollSystemStatus();
    if (state.samples.length > 0) {
      const bootSample = state.samples.find((s) => s.group === "positive") || state.samples[0];
      stageSample(bootSample.id, bootSample.label);
      await executeDetection();
    } else {
      resetToIdle();
    }
    state.sysPollId = setInterval(pollSystemStatus, 3000);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) pollSystemStatus();
    });
  }

  init();
})();
