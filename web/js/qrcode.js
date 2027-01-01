// Pure Frontend ISO/IEC 18004 QR Code SVG Generator (Versions 1-6, ECC Level L)
// Zero external dependencies — works completely offline for LAN URL scanning

window.QrCodeSvg = (function () {
  // Versions 1 to 6, Level L parameters: [size, totalDataCodewords, ecCodewordsPerBlock, numBlocks, alignmentCenters]
  const VERSION_TABLE = [
    null,
    { size: 21, dataCw: 19, ecCw: 7, blocks: 1, align: [] },
    { size: 25, dataCw: 34, ecCw: 10, blocks: 1, align: [6, 18] },
    { size: 29, dataCw: 55, ecCw: 15, blocks: 1, align: [6, 22] },
    { size: 33, dataCw: 80, ecCw: 20, blocks: 1, align: [6, 26] },
    { size: 37, dataCw: 108, ecCw: 26, blocks: 1, align: [6, 30] },
    { size: 41, dataCw: 136, ecCw: 18, blocks: 2, align: [6, 34] }
  ];

  // GF(256) log/exp tables with primitive polynomial 0x11D
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function initGalois() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      EXP[i] = EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(dataBytes, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const rem = new Uint8Array(ecCount);
    for (let i = 0; i < dataBytes.length; i++) {
      const factor = dataBytes[i] ^ rem[0];
      for (let j = 0; j < ecCount - 1; j++) {
        rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
      }
      rem[ecCount - 1] = gfMul(gen[ecCount], factor);
    }
    return rem;
  }

  function encodeCodewords(text) {
    const utf8 = new TextEncoder().encode(text);
    let ver = 1;
    while (ver <= 6 && utf8.length + 2 > VERSION_TABLE[ver].dataCw) {
      ver++;
    }
    if (ver > 6) throw new Error('QR URL too long');

    const spec = VERSION_TABLE[ver];
    const bits = [];
    function pushBits(val, len) {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    }

    // Byte mode indicator (0100) + 8-bit length
    pushBits(0b0100, 4);
    pushBits(utf8.length, 8);
    for (const b of utf8) pushBits(b, 8);

    // Terminator up to 4 bits
    const maxBits = spec.dataCw * 8;
    const term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);

    while (bits.length % 8 !== 0) bits.push(0);

    const dataBytes = new Uint8Array(spec.dataCw);
    for (let i = 0; i < bits.length / 8; i++) {
      let byte = 0;
      for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
      dataBytes[i] = byte;
    }

    let padToggle = true;
    for (let i = bits.length / 8; i < spec.dataCw; i++) {
      dataBytes[i] = padToggle ? 0xec : 0x11;
      padToggle = !padToggle;
    }

    // Interleave blocks (1 block for V1-5, 2 blocks for V6)
    const blockSize = spec.dataCw / spec.blocks;
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < spec.blocks; b++) {
      const slice = dataBytes.subarray(b * blockSize, (b + 1) * blockSize);
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ecCw));
    }

    const finalBytes = [];
    for (let i = 0; i < blockSize; i++) {
      for (let b = 0; b < spec.blocks; b++) finalBytes.push(dataBlocks[b][i]);
    }
    for (let i = 0; i < spec.ecCw; i++) {
      for (let b = 0; b < spec.blocks; b++) finalBytes.push(ecBlocks[b][i]);
    }

    return { ver, spec, finalBytes };
  }

  function buildMatrix(text) {
    const { spec, finalBytes } = encodeCodewords(text);
    const size = spec.size;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const reserved = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunctionModule(r, c, dark) {
      if (r < 0 || c < 0 || r >= size || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      reserved[r][c] = 1;
    }

    function drawFinder(topR, leftC) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const r = topR + dr;
          const c = leftC + dc;
          if (r < 0 || c < 0 || r >= size || c >= size) continue;
          const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
          const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
          setFunctionModule(r, c, inOuter && (onBorder || inCenter));
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunctionModule(6, i, i % 2 === 0);
      setFunctionModule(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const centers = spec.align;
    for (const r of centers) {
      for (const c of centers) {
        if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunctionModule(r + dr, c + dc, dist !== 1);
          }
        }
      }
    }

    // Reserve format information areas & dark module
    for (let i = 0; i < 9; i++) {
      if (i !== 6) {
        reserved[8][i] = 1;
        reserved[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) {
      reserved[8][size - 1 - i] = 1;
      reserved[size - 1 - i][8] = 1;
    }
    setFunctionModule(size - 8, 8, true);

    // Place data bits with Mask 0: (r + c) % 2 === 0
    const allBits = [];
    for (const byte of finalBytes) {
      for (let b = 7; b >= 0; b--) allBits.push((byte >> b) & 1);
    }

    let bitIdx = 0;
    let upward = true;
    for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
      if (rightCol === 6) rightCol = 5;
      for (let step = 0; step < size; step++) {
        const r = upward ? size - 1 - step : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = rightCol - dc;
          if (!reserved[r][c]) {
            const bit = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
            const mask = (r + c) % 2 === 0 ? 1 : 0;
            modules[r][c] = bit ^ mask;
          }
        }
      }
      upward = !upward;
    }

    // Write Format Info for Level L (01) + Mask 0 (000) => data = 0b01000 = 8
    const fmtData = 0b01000;
    let rem = fmtData << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    }
    const fmtBits = ((fmtData << 10) | rem) ^ 0x5412;

    // First copy (top-left finder perimeter: column 8 vertically, then row 8 horizontally)
    for (let i = 0; i <= 5; i++) modules[i][8] = (fmtBits >> i) & 1;
    modules[7][8] = (fmtBits >> 6) & 1;
    modules[8][8] = (fmtBits >> 7) & 1;
    modules[8][7] = (fmtBits >> 8) & 1;
    for (let i = 9; i <= 14; i++) modules[8][14 - i] = (fmtBits >> i) & 1;

    // Second copy (top-right row 8 & bottom-left column 8)
    for (let i = 0; i <= 7; i++) modules[8][size - 1 - i] = (fmtBits >> i) & 1;
    for (let i = 8; i <= 14; i++) modules[size - 15 + i][8] = (fmtBits >> i) & 1;

    return { size, modules };
  }

  function renderSvg(text, pixelSize = 168) {
    try {
      const { size, modules } = buildMatrix(text);
      const quiet = 2;
      const total = size + quiet * 2;
      let pathD = '';
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (modules[r][c]) {
            pathD += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelSize}" height="${pixelSize}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges">
        <rect width="${total}" height="${total}" fill="#ffffff"/>
        <path d="${pathD}" fill="#111827"/>
      </svg>`;
    } catch (e) {
      return `<div style="padding:12px;font-size:12px;color:#64748b;">網址過長無法產生 QR Code</div>`;
    }
  }

  return { renderSvg };
})();
