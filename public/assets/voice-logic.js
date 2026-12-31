/* Claude Desk · voice helpers shared by the browser UI and its unit tests.
 * Classic script (no build step): exposes window.CadVoiceLogic.
 * Pure math only: audio resampling, silence-based utterance detection, WAV
 * encoding, transcript joining and spoken-choice matching. No DOM, no network. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CadVoiceLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ── resampling: microphone AudioContext rate → 16 kHz mono for whisper ──
  function createResampler(inRate, outRate) {
    inRate = Number(inRate) || 48000; outRate = Number(outRate) || 16000;
    var passthrough = inRate === outRate;
    var step = inRate / outRate;
    var buf = new Float32Array(0);
    var nextPos = 0;
    return {
      process: function (chunk) {
        if (!chunk || !chunk.length) return new Float32Array(0);
        if (passthrough) return chunk instanceof Float32Array ? chunk : Float32Array.from(chunk);
        var merged = new Float32Array(buf.length + chunk.length);
        merged.set(buf, 0); merged.set(chunk, buf.length);
        buf = merged;
        var out = [];
        while (true) {
          var i = Math.floor(nextPos), frac = nextPos - i;
          if (i >= buf.length) break;
          if (frac !== 0 && i + 1 >= buf.length) break; // need the next input sample to interpolate
          out.push(frac === 0 ? buf[i] : buf[i] * (1 - frac) + buf[i + 1] * frac);
          nextPos += step;
        }
        // nextPos may point past the samples we currently hold; only consume what exists
        // and keep pointing at the same absolute input position for the next chunk.
        var drop = Math.min(Math.floor(nextPos), buf.length);
        if (drop > 0) { buf = buf.slice(drop); nextPos -= drop; }
        return Float32Array.from(out);
      },
      // Number of input samples held back waiting for their interpolation partner.
      get pending() { return buf.length; },
    };
  }

  function rms(frame) {
    if (!frame || !frame.length) return 0;
    var sum = 0;
    for (var i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    return Math.sqrt(sum / frame.length);
  }

  function floatToPcm16(frame) {
    var out = new Int16Array(frame.length);
    for (var i = 0; i < frame.length; i++) {
      var s = frame[i];
      if (!(s === s)) s = 0; // NaN guard
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
  }

  /** Canonical 44-byte RIFF/WAVE header + little-endian mono PCM16. */
  function encodeWav(pcm16, sampleRate) {
    sampleRate = Number(sampleRate) || 16000;
    var dataBytes = pcm16.length * 2;
    var buf = new ArrayBuffer(44 + dataBytes);
    var view = new DataView(buf);
    var writeStr = function (off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); writeStr(8, 'WAVE');
    writeStr(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    writeStr(36, 'data'); view.setUint32(40, dataBytes, true);
    var off = 44;
    for (var i = 0; i < pcm16.length; i++, off += 2) view.setInt16(off, pcm16[i], true);
    return buf;
  }

  /**
   * Energy-based endpointer with an adaptive noise floor and a rolling pre-roll.
   * Feed it 16 kHz Float32 frames of any size. It returns events:
   *   { type: 'start' }                         speech began (pre-roll is already kept)
   *   { type: 'discard', reason }               a blip too short to be an idea
   *   { type: 'end', samples, durationMs, reason }  a complete utterance to upload
   */
  function createVad(opts) {
    opts = opts || {};
    var sampleRate = opts.sampleRate || 16000;
    var minThreshold = opts.minThreshold != null ? opts.minThreshold : 0.012;
    var noiseMultiplier = opts.noiseMultiplier != null ? opts.noiseMultiplier : 3;
    var attackChunks = Math.max(1, opts.attackChunks || 2);
    var endSilenceSamples = Math.round((opts.endSilenceMs != null ? opts.endSilenceMs : 900) * sampleRate / 1000);
    var maxSamples = Math.round((opts.maxUtteranceMs != null ? opts.maxUtteranceMs : 12000) * sampleRate / 1000);
    var preRollSamples = Math.round((opts.preRollMs != null ? opts.preRollMs : 300) * sampleRate / 1000);
    var minUtteranceSamples = Math.round((opts.minUtteranceMs != null ? opts.minUtteranceMs : 350) * sampleRate / 1000);
    // The quietest useful gate: room tone sits far below conversational speech once AGC is on.
    var noise = opts.noiseFloor != null ? opts.noiseFloor : 0.004;
    var ring = []; var ringLen = 0;
    var chunks = []; var total = 0;
    var speaking = false; var silence = 0; var above = 0; var last = new Float32Array(0);
    var api = { level: 0, speaking: false, noise: noise };

    function threshold() { return Math.max(minThreshold, noise * noiseMultiplier); }
    function resetSpeech() { speaking = false; api.speaking = false; chunks = []; total = 0; silence = 0; above = 0; ring = []; ringLen = 0; }
    function finalize(reason) {
      var len = total;
      var arr = new Float32Array(len); var off = 0;
      for (var i = 0; i < chunks.length; i++) { arr.set(chunks[i], off); off += chunks[i].length; }
      resetSpeech();
      if (len < minUtteranceSamples) return { type: 'discard', reason: len < 40 ? 'empty' : 'too_short', durationMs: Math.round(len * 1000 / sampleRate) };
      return { type: 'end', samples: arr, durationMs: Math.round(len * 1000 / sampleRate), reason: reason || 'silence' };
    }
    api.process = function (frame) {
      if (!frame || !frame.length) return [];
      var events = [];
      var r = rms(frame);
      api.level = r; last = frame;
      var thr = threshold();
      if (!speaking) {
        if (r < thr) {
          // Track room tone slowly while nobody is talking.
          noise = noise * 0.97 + r * 0.03; api.noise = noise;
          above = 0;
        } else {
          above++;
        }
        ring.push(frame); ringLen += frame.length;
        while (ringLen - ring[0].length >= preRollSamples) { ringLen -= ring.shift().length; }
        if (above >= attackChunks) {
          speaking = true; api.speaking = true;
          chunks = ring.slice(); total = ringLen; silence = 0; above = 0;
          ring = []; ringLen = 0;
          events.push({ type: 'start' });
        }
        return events;
      }
      chunks.push(frame); total += frame.length;
      // Hysteresis: quiet speech tails still count as voice until comfortably below the gate.
      if (r >= Math.max(minThreshold, thr * 0.7)) silence = 0; else silence += frame.length;
      if (silence >= endSilenceSamples) events.push(finalize('silence'));
      else if (total >= maxSamples) events.push(finalize('max_length'));
      return events;
    };
    /** Explicit stop (user tapped stop / hung up): close whatever is being said right now. */
    api.flush = function () {
      if (!speaking) return null;
      return finalize('flushed');
    };
    api.reset = function () { resetSpeech(); noise = opts.noiseFloor != null ? opts.noiseFloor : 0.004; api.noise = noise; api.level = 0; };
    api.snapshot = function () { return { speaking: speaking, level: api.level, noise: noise, threshold: threshold(), samples: total }; };
    return api;
  }

  // ── text helpers ──
  /** Append a dictated fragment to text already in the composer without eating spaces. */
  function joinDictation(existing, addition) {
    existing = typeof existing === 'string' ? existing : '';
    addition = typeof addition === 'string' ? addition.trim() : '';
    if (!addition) return existing;
    if (!existing) return addition;
    var a = existing.charAt(existing.length - 1), b = addition.charAt(0);
    if (/\s/.test(a)) return existing + addition;
    if (/[A-Za-z0-9]/.test(a) && /[A-Za-z0-9]/.test(b)) return existing + ' ' + addition;
    if (/[A-Za-z0-9]/.test(a) && /[\u3400-\u9fff]/.test(b)) return existing + ' ' + addition;
    if (/[\u3400-\u9fff，。！？；：、）]/.test(a) && /[A-Za-z0-9]/.test(b)) return existing + ' ' + addition;
    return existing + addition;
  }

  /** All assistant prose that arrived after `baselineCount` messages. */
  function extractNewReply(messages, baselineCount) {
    if (!Array.isArray(messages)) return '';
    var parts = [];
    for (var i = Math.max(0, baselineCount | 0); i < messages.length; i++) {
      var m = messages[i];
      if (!m || m.role !== 'assistant') continue;
      var text = typeof m.content === 'string' ? m.content.trim() : '';
      if (text) parts.push(text);
    }
    return parts.join('\n\n').trim();
  }

  var CN_DIGITS = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  function cnNumber(s) {
    if (!s) return null;
    if (s === '十') return 10;
    var m = /^十([一二两三四五六七八九])$/.exec(s);
    if (m) return 10 + CN_DIGITS[m[1]];
    if (s.length === 1 && CN_DIGITS[s] != null) return CN_DIGITS[s];
    return null;
  }

  /**
   * Map a spoken answer to an AskUserQuestion option. Only unambiguous answers
   * match: an explicit ordinal/number, or one option's label. Anything else
   * returns null so the caller can ask again rather than guess.
   */
  function matchSpokenChoice(raw, prompt) {
    var options = prompt && Array.isArray(prompt.options) ? prompt.options.filter(function (o) { return o && !o.other; }) : [];
    if (!options.length) return null;
    var text = String(raw == null ? '' : raw).replace(/[\s，。！？、,.!?：:；;"'“”‘’（）()]/g, '');
    if (!text) return null;
    if (/^(跳过|跳过这题|取消|算了|不用了|不选|跳过吧|先跳过|都不要)$/.test(text)) return { action: 'cancel', index: null };
    if (prompt.multiSelect) return null; // multi-select needs review on screen
    // 1. Say an option's label. Strip punctuation so "方案 A" and "方案A" are the same answer.
    var norm = function (s) { return String(s || '').replace(/[\s，。！？、,.!?：:；;"'“”‘’（）()【】\[\]]/g, '').toLowerCase(); };
    var t = norm(raw);
    var hits = [];
    for (var i = 0; i < options.length; i++) {
      var label = norm(options[i].label);
      if (!label) continue;
      if (t === label || (label.length >= 2 && t.indexOf(label) >= 0)) hits.push({ o: options[i], len: label.length });
    }
    if (hits.length) {
      hits.sort(function (a, b) { return b.len - a.len; });
      if (hits.length > 1 && hits[0].len === hits[1].len && Number(hits[0].o.index) !== Number(hits[1].o.index)) return null; // two options fit equally well
      return { action: 'select', index: Number(hits[0].o.index) };
    }
    // 2. Say the option's number: "二", "第二个", "选 3".
    var ord = /^(?:我)?(?:选|选择|要|就|点|按)?(?:第)?([0-9]{1,2}|[零〇一二两三四五六七八九十]{1,3})(?:个|项|项吧|号|条)?(?:吧|好了)?$/.exec(text);
    if (ord) {
      var num = /^[0-9]+$/.test(ord[1]) ? Number(ord[1]) : cnNumber(ord[1]);
      if (num != null) {
        var byIndex = options.filter(function (o) { return Number(o.index) === num; });
        if (byIndex.length === 1) return { action: 'select', index: Number(byIndex[0].index) };
      }
    }
    // 3. Say its position as a letter: "选B" is the second selectable option.
    var pick = /^(?:我)?(?:选|选择|要|就|点|按)?(?:选项|方案|选)?([a-fA-F])(?:吧|好了)?$/.exec(text);
    if (pick) {
      var pos = 'abcdefgh'.indexOf(pick[1].toLowerCase());
      if (pos >= 0 && pos < options.length) return { action: 'select', index: Number(options[pos].index) };
    }
    return null;
  }

  return {
    createResampler: createResampler, rms: rms, floatToPcm16: floatToPcm16, encodeWav: encodeWav, createVad: createVad,
    joinDictation: joinDictation, extractNewReply: extractNewReply, matchSpokenChoice: matchSpokenChoice,
  };
});
