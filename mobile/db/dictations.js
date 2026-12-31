// Every dictation, saved on the phone with its raw recording, so any of them can be
// played back, copied, or sent again ("retry") later, even with no network at the time.
//
// How recordings get here: the bubble (native FloatingBubbleService) records straight
// to filesDir/mutter-pending/<time>-<persona>.wav while you speak. When the text comes
// back it writes <time>-<persona>.json next to it ({ transcript, text, ... }). A WAV
// with no JSON after a while is a dictation that failed. importPendingRecordings()
// moves both into the app's own history folder and indexes them in SQLite.
import * as FileSystem from "expo-file-system/legacy";
import { File } from "expo-file-system";
import { useEffect, useState } from "react";
import { getDb, notifyChange, subscribe } from "./database";
import { API_BASE_URL } from "../api.config";

const PENDING_DIR = `${FileSystem.documentDirectory}mutter-pending/`;
export const HISTORY_DIR = `${FileSystem.documentDirectory}mutter-history/`;
const WAV_HEADER_BYTES = 44;
const BYTES_PER_MS = 32; // 16 kHz, 16-bit, mono
const MIN_AUDIO_BYTES = 9_644; // header + ~0.3 s
// A WAV with no result file younger than this may still be recording or waiting.
const SETTLE_MS = 25_000;
const PERSONAS = ["Work", "Email", "Personal", "Other"];

export const countWords = (text) => (text || "").trim().split(/\s+/).filter(Boolean).length;

function rowToItem(row) {
  if (!row) return null;
  return { ...row, starred: Boolean(row.starred) };
}

// ---------------------------------------------------------------- queries

export function listDictations({ search = "", filter = "all", limit = 200 } = {}) {
  const where = [];
  const args = [];
  if (search.trim()) {
    where.push("(text LIKE ? OR transcript LIKE ?)");
    const like = `%${search.trim()}%`;
    args.push(like, like);
  }
  if (filter === "failed") where.push("status != 'done'");
  else if (filter === "starred") where.push("starred = 1");
  else if (PERSONAS.includes(filter)) {
    where.push("persona = ?");
    args.push(filter);
  }
  const sql =
    "SELECT * FROM dictations" +
    (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY created_at DESC LIMIT ?";
  return getDb().getAllSync(sql, ...args, limit).map(rowToItem);
}

export function getDictation(id) {
  return rowToItem(getDb().getFirstSync("SELECT * FROM dictations WHERE id = ?", id));
}

export function listAttempts(id) {
  return getDb().getAllSync(
    "SELECT * FROM attempts WHERE dictation_id = ? ORDER BY created_at DESC",
    id
  );
}

export function getStats() {
  const db = getDb();
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  const totals = db.getFirstSync(
    "SELECT COUNT(*) AS count, COALESCE(SUM(word_count), 0) AS words, COALESCE(SUM(duration_ms), 0) AS ms FROM dictations WHERE status = 'done'"
  );
  const today = db.getFirstSync(
    "SELECT COUNT(*) AS count, COALESCE(SUM(word_count), 0) AS words FROM dictations WHERE status = 'done' AND created_at >= ?",
    startOfDay.getTime()
  );
  const failed = db.getFirstSync("SELECT COUNT(*) AS count FROM dictations WHERE status != 'done'");
  // Day streak: consecutive days (ending today or yesterday) with at least one dictation.
  const days = db
    .getAllSync(
      "SELECT DISTINCT date(created_at / 1000, 'unixepoch', 'localtime') AS day FROM dictations WHERE status = 'done' ORDER BY day DESC LIMIT 400"
    )
    .map((row) => row.day);
  let streak = 0;
  const cursor = new Date();
  const fmt = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (days[0] !== fmt(cursor)) cursor.setDate(cursor.getDate() - 1);
  for (const day of days) {
    if (day !== fmt(cursor)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  // Typing ~40 wpm vs speaking: minutes saved = words / 40 - speaking time.
  const savedMinutes = Math.max(0, Math.round(totals.words / 40 - totals.ms / 60000));
  return {
    total: totals.count,
    words: totals.words,
    todayCount: today.count,
    todayWords: today.words,
    failed: failed.count,
    streak,
    savedMinutes,
  };
}

// ---------------------------------------------------------------- writes

function upsert(item) {
  const now = Date.now();
  getDb().runSync(
    `INSERT INTO dictations (id, created_at, updated_at, persona, output_language, transcript, text, status, error, audio_uri, duration_ms, word_count, source)
     VALUES ($id, $created_at, $now, $persona, $output_language, $transcript, $text, $status, $error, $audio_uri, $duration_ms, $word_count, $source)
     ON CONFLICT(id) DO UPDATE SET
       updated_at = $now,
       transcript = COALESCE($transcript, transcript),
       text = COALESCE($text, text),
       -- a late "failed" (WAV settled before its result arrived) never undoes text we already have
       status = CASE WHEN $status = 'failed' AND text IS NOT NULL THEN status ELSE $status END,
       error = CASE WHEN $status = 'failed' AND text IS NOT NULL THEN error ELSE $error END,
       audio_uri = COALESCE($audio_uri, audio_uri),
       duration_ms = COALESCE($duration_ms, duration_ms),
       word_count = CASE WHEN $text IS NULL THEN word_count ELSE $word_count END`,
    {
      $id: item.id,
      $created_at: item.created_at,
      $now: now,
      $persona: item.persona || "Work",
      $output_language: item.output_language || "en",
      $transcript: item.transcript ?? null,
      $text: item.text ?? null,
      $status: item.status,
      $error: item.error ?? null,
      $audio_uri: item.audio_uri ?? null,
      $duration_ms: item.duration_ms ?? null,
      $word_count: countWords(item.text),
      $source: item.source || "bubble",
    }
  );
}

export function setStarred(id, starred) {
  getDb().runSync("UPDATE dictations SET starred = ?, updated_at = ? WHERE id = ?", starred ? 1 : 0, Date.now(), id);
  notifyChange("dictations");
}

export function updateText(id, text) {
  getDb().runSync(
    "UPDATE dictations SET text = ?, word_count = ?, updated_at = ? WHERE id = ?",
    text,
    countWords(text),
    Date.now(),
    id
  );
  notifyChange("dictations");
}

export async function deleteDictation(id) {
  const item = getDictation(id);
  if (item?.remote_id) getDb().runSync("INSERT OR IGNORE INTO hidden_remote (remote_id) VALUES (?)", item.remote_id);
  getDb().runSync("DELETE FROM dictations WHERE id = ?", id);
  if (item?.audio_uri) await FileSystem.deleteAsync(item.audio_uri, { idempotent: true }).catch(() => {});
  notifyChange("dictations");
}

export async function deleteAllDictations({ forgetHidden = false } = {}) {
  getDb().execSync(
    "INSERT OR IGNORE INTO hidden_remote (remote_id) SELECT remote_id FROM dictations WHERE remote_id IS NOT NULL; DELETE FROM attempts; DELETE FROM dictations;"
  );
  if (forgetHidden) getDb().execSync("DELETE FROM hidden_remote;");
  await FileSystem.deleteAsync(HISTORY_DIR, { idempotent: true }).catch(() => {});
  notifyChange("dictations");
}

// Recordings older than `days` lose their audio (the text stays).
export async function pruneAudioOlderThan(days) {
  const cutoff = Date.now() - days * 86_400_000;
  const rows = getDb().getAllSync(
    "SELECT id, audio_uri FROM dictations WHERE audio_uri IS NOT NULL AND status = 'done' AND created_at < ?",
    cutoff
  );
  for (const row of rows) {
    await FileSystem.deleteAsync(row.audio_uri, { idempotent: true }).catch(() => {});
    getDb().runSync("UPDATE dictations SET audio_uri = NULL WHERE id = ?", row.id);
  }
  if (rows.length) notifyChange("dictations");
  return rows.length;
}

export async function storageUsedBytes() {
  const names = await FileSystem.readDirectoryAsync(HISTORY_DIR).catch(() => []);
  let total = 0;
  for (const name of names) {
    const info = await FileSystem.getInfoAsync(HISTORY_DIR + name).catch(() => null);
    if (info?.exists) total += info.size || 0;
  }
  return total;
}

// ---------------------------------------------------------------- import from the bubble

// A recording cut short (app killed mid-dictation) still has zero sizes in its WAV
// header; players then treat it as empty. Fill them in from the file length.
function fixWavHeader(uri) {
  try {
    const file = new File(uri);
    const size = file.size;
    if (!size || size <= WAV_HEADER_BYTES) return;
    const handle = file.open();
    try {
      handle.offset = 40;
      const current = handle.readBytes(4);
      const dataSize = current[0] | (current[1] << 8) | (current[2] << 16) | (current[3] << 24);
      if (dataSize !== 0) return;
      const le = (n) => new Uint8Array([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]);
      handle.offset = 4;
      handle.writeBytes(le(size - 8));
      handle.offset = 40;
      handle.writeBytes(le(size - WAV_HEADER_BYTES));
    } finally {
      handle.close();
    }
  } catch {
    // playback may fail for this one file; retry still works (the server fixes headers too)
  }
}

let importing = null;

export function importPendingRecordings() {
  if (!importing) {
    importing = runImport().finally(() => {
      importing = null;
    });
  }
  return importing;
}

async function runImport() {
  const names = await FileSystem.readDirectoryAsync(PENDING_DIR).catch(() => []);
  if (!names.length) return 0;
  await FileSystem.makeDirectoryAsync(HISTORY_DIR, { intermediates: true }).catch(() => {});
  const wavs = names.filter((name) => name.endsWith(".wav"));
  let imported = 0;

  for (const name of wavs) {
    const stem = name.slice(0, -4);
    const [time, persona] = stem.split("-");
    const createdAt = Number(time);
    if (!Number.isFinite(createdAt)) continue;
    const wavUri = PENDING_DIR + name;
    const jsonUri = `${PENDING_DIR}${stem}.json`;
    const info = await FileSystem.getInfoAsync(wavUri).catch(() => null);
    if (!info?.exists) continue;

    let result = null;
    if (names.includes(`${stem}.json`)) {
      result = await FileSystem.readAsStringAsync(jsonUri)
        .then((raw) => JSON.parse(raw))
        .catch(() => null);
    }
    const settled = Date.now() / 1000 - (info.modificationTime || 0) > SETTLE_MS / 1000;
    if (!result && !settled) continue; // still recording or waiting for its text

    if (info.size < MIN_AUDIO_BYTES && !result?.text) {
      await FileSystem.deleteAsync(wavUri, { idempotent: true }).catch(() => {});
      continue;
    }

    const target = `${HISTORY_DIR}${stem}.wav`;
    await FileSystem.moveAsync({ from: wavUri, to: target }).catch(() => {});
    fixWavHeader(target);
    const durationMs = Math.max(0, Math.round((info.size - WAV_HEADER_BYTES) / BYTES_PER_MS));
    const ok = Boolean(result?.text);
    upsert({
      id: stem,
      created_at: createdAt,
      persona: PERSONAS.includes(persona) ? persona : "Work",
      output_language: result?.outputLanguage || "en",
      transcript: result?.transcript || null,
      text: result?.text || null,
      status: ok ? "done" : "failed",
      error: ok ? null : result?.error || "Not sent. Tap retry to turn it into text.",
      audio_uri: target,
      duration_ms: durationMs,
      source: "bubble",
    });
    if (result) await FileSystem.deleteAsync(jsonUri, { idempotent: true }).catch(() => {});
    imported += 1;
  }

  // Result files whose WAV is already gone (e.g. a very short clip) still carry text.
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const stem = name.slice(0, -5);
    if (wavs.includes(`${stem}.wav`)) continue;
    const result = await FileSystem.readAsStringAsync(PENDING_DIR + name)
      .then((raw) => JSON.parse(raw))
      .catch(() => null);
    const [time, persona] = stem.split("-");
    if (result?.text && Number.isFinite(Number(time))) {
      upsert({
        id: stem,
        created_at: Number(time),
        persona: PERSONAS.includes(persona) ? persona : "Work",
        output_language: result.outputLanguage || "en",
        transcript: result.transcript || null,
        text: result.text,
        status: "done",
        source: "bubble",
      });
      imported += 1;
    }
    await FileSystem.deleteAsync(PENDING_DIR + name, { idempotent: true }).catch(() => {});
  }

  if (imported) notifyChange("dictations");
  return imported;
}

// ---------------------------------------------------------------- retry

// A retry that was running when the app was closed would stay "retrying" forever.
export function recoverInterruptedRetries() {
  getDb().runSync(
    "UPDATE dictations SET status = CASE WHEN text IS NULL THEN 'failed' ELSE 'done' END, error = CASE WHEN text IS NULL THEN 'Not sent. Tap retry to turn it into text.' ELSE NULL END WHERE status = 'retrying'"
  );
  // A row that has its text is never "not sent" (an older import could mark it so when
  // the recording settled before its result file arrived).
  getDb().runSync("UPDATE dictations SET status = 'done', error = NULL WHERE status = 'failed' AND text IS NOT NULL");
}

// Longest wait for the server, on top of the recording's own length (long ones take longer to send).
const RETRY_LIMIT_MS = 45_000;
const running = new Map(); // dictation id -> stop(reason) of the retry being sent

// Stops waiting for a retry. The recording stays, so it can be sent again later.
export function cancelRetry(id) {
  const error = new Error("Cancelled. The recording is still saved");
  error.cancelled = true;
  running.get(id)?.(error);
}

// Sends a saved recording again. persona/outputLanguage default to the original ones,
// so "retry" can also mean "rewrite this as an email" or "give it to me in Hindi".
export async function retryDictation(id, options = {}) {
  if (running.has(id)) throw new Error("This one is already being sent");
  let stop;
  const stopped = new Promise((_, reject) => (stop = reject));
  stopped.catch(() => {}); // it may be stopped at a moment when nothing is waiting on it
  running.set(id, stop);
  const timer = setTimeout(
    () => stop(new Error("Mutter didn't answer in time. Try again")),
    RETRY_LIMIT_MS + (getDictation(id)?.duration_ms || 0)
  );
  try {
    return await sendAgain(id, options, stopped);
  } finally {
    clearTimeout(timer);
    running.delete(id);
  }
}

// `stopped` rejects when the user cancels or time runs out.
async function sendAgain(id, { token, persona, outputLanguage }, stopped) {
  let item = getDictation(id);
  if (!item) throw new Error("This dictation no longer exists");
  if (!token) throw new Error("Sign in to send it again");
  if (!item.audio_uri && item.remote_audio) {
    await Promise.race([ensureLocalAudio(item, token), stopped]);
    item = getDictation(id);
  }
  if (!item.audio_uri) throw new Error("The recording for this one was removed");
  const info = await FileSystem.getInfoAsync(item.audio_uri).catch(() => null);
  if (!info?.exists) throw new Error("The recording for this one was removed");

  const usePersona = persona || item.persona || "Work";
  const useLanguage = outputLanguage || item.output_language || "en";
  let task = null;
  getDb().runSync("UPDATE dictations SET status = 'retrying', error = NULL, updated_at = ? WHERE id = ?", Date.now(), id);
  notifyChange("dictations");

  try {
    task = FileSystem.createUploadTask(`${API_BASE_URL}/api/speech-to-text-translate`, item.audio_uri, {
      httpMethod: "POST",
      uploadType: FileSystem.FileSystemUploadType.MULTIPART,
      fieldName: "file",
      mimeType: "audio/wav",
      parameters: { persona: usePersona, output: useLanguage },
      headers: { Authorization: `Bearer ${token}` },
    });
    const response = await Promise.race([task.uploadAsync(), stopped]);
    if (!response) throw new Error("Could not send it");
    let data = {};
    try {
      data = JSON.parse(response.body || "{}");
    } catch {
      data = {};
    }
    if (response.status === 401) throw new Error("Sign in again to send it");
    if (response.status === 429) throw new Error(data.error || "Daily limit reached");
    if (response.status !== 200 || !data.parsedOutput) throw new Error(data.error || "No words were heard");

    const db = getDb();
    // Keep the first version too, so "Versions" always shows what was typed originally.
    if (item.text) {
      const kept = db.getFirstSync("SELECT 1 AS found FROM attempts WHERE dictation_id = ? AND text = ?", id, item.text);
      if (!kept) {
        db.runSync(
          "INSERT INTO attempts (dictation_id, created_at, persona, output_language, transcript, text, error) VALUES (?, ?, ?, ?, ?, ?, NULL)",
          id,
          item.created_at,
          item.persona,
          item.output_language,
          item.transcript,
          item.text
        );
      }
    }
    db.runSync(
      "INSERT INTO attempts (dictation_id, created_at, persona, output_language, transcript, text, error) VALUES (?, ?, ?, ?, ?, ?, NULL)",
      id,
      Date.now(),
      usePersona,
      useLanguage,
      data.transcript || null,
      data.parsedOutput
    );
    db.runSync(
      "UPDATE dictations SET status = 'done', error = NULL, persona = ?, output_language = ?, transcript = ?, text = ?, word_count = ?, updated_at = ? WHERE id = ?",
      usePersona,
      useLanguage,
      data.transcript || item.transcript,
      data.parsedOutput,
      countWords(data.parsedOutput),
      Date.now(),
      id
    );
    notifyChange("dictations");
    return getDictation(id);
  } catch (error) {
    task?.cancelAsync().catch(() => {}); // does nothing if the server already answered
    const message = error?.message || "Could not send it";
    // Cancelling isn't a failed attempt, so it leaves no entry in Versions.
    if (!error?.cancelled) {
      getDb().runSync(
        "INSERT INTO attempts (dictation_id, created_at, persona, output_language, error) VALUES (?, ?, ?, ?, ?)",
        id,
        Date.now(),
        usePersona,
        useLanguage,
        message
      );
    }
    getDb().runSync(
      "UPDATE dictations SET status = ?, error = ?, updated_at = ? WHERE id = ?",
      item.text ? "done" : "failed",
      item.text ? null : error?.cancelled ? "Not sent. Tap retry to turn it into text." : message,
      Date.now(),
      id
    );
    notifyChange("dictations");
    throw error?.cancelled ? error : new Error(message);
  }
}

// ---------------------------------------------------------------- the account's copy

// Downloads the recording kept on the account for a dictation the phone has no audio
// for (dictations from before this version), so it can be played and retried.
export async function ensureLocalAudio(item, token) {
  if (item.audio_uri) return item.audio_uri;
  if (!item.remote_id || !item.remote_audio) throw new Error("There is no recording for this one");
  if (!token) throw new Error("Sign in to get this recording");
  const response = await fetch(`${API_BASE_URL}/api/translations/${encodeURIComponent(item.remote_id)}/audio`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await response.json().catch(() => null)) || {};
  if (response.status === 404 && data.error) {
    // The server answered for this dictation: nothing was saved with it.
    getDb().runSync("UPDATE dictations SET remote_audio = 0 WHERE id = ?", item.id);
    notifyChange("dictations");
    throw new Error(data.error);
  }
  if (response.status === 404) {
    // A server from before this version has no route for it yet; keep the row as it is.
    throw new Error("This recording is on your account, but the Mutter server needs an update to send it");
  }
  if (!response.ok || !data.url) throw new Error(data.error || "Couldn't get the recording. Try again");
  await FileSystem.makeDirectoryAsync(HISTORY_DIR, { intermediates: true }).catch(() => {});
  const target = `${HISTORY_DIR}${item.id}.wav`;
  const result = await FileSystem.downloadAsync(data.url, target);
  if (result.status !== 200) {
    await FileSystem.deleteAsync(target, { idempotent: true }).catch(() => {});
    throw new Error("Couldn't get the recording. Try again");
  }
  fixWavHeader(target);
  const info = await FileSystem.getInfoAsync(target).catch(() => null);
  const durationMs = info?.size ? Math.max(0, Math.round((info.size - WAV_HEADER_BYTES) / BYTES_PER_MS)) : null;
  getDb().runSync(
    "UPDATE dictations SET audio_uri = ?, duration_ms = COALESCE(duration_ms, ?), updated_at = ? WHERE id = ?",
    target,
    durationMs,
    Date.now(),
    item.id
  );
  notifyChange("dictations");
  return target;
}

const LEGACY_LANGUAGE = (code) => (!code || /^[a-z]{2}-IN$/i.test(code) ? "en" : code);
let syncing = null;

// Brings every dictation saved on the account into the phone's history (older
// versions of the app only kept them there). Matches ones the phone already has,
// skips ones deleted here, and never touches local text. Safe to call often.
export function syncFromAccount(token) {
  if (!token) return Promise.resolve(0);
  if (!syncing) {
    syncing = runSync(token).finally(() => {
      syncing = null;
    });
  }
  return syncing;
}

async function runSync(token) {
  const db = getDb();
  let before = null;
  let added = 0;
  for (let page = 0; page < 20; page += 1) {
    const url = `${API_BASE_URL}/api/translations?limit=200${before ? `&before=${encodeURIComponent(before)}` : ""}`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) break;
    const rows = await response.json().catch(() => []);
    if (!Array.isArray(rows) || rows.length === 0) break;
    db.withTransactionSync(() => {
      for (const row of rows) {
        if (!row?.id || !row.translated_text) continue;
        const remoteId = String(row.id);
        if (db.getFirstSync("SELECT 1 AS hit FROM hidden_remote WHERE remote_id = ?", remoteId)) continue;
        const known = db.getFirstSync("SELECT id, remote_audio FROM dictations WHERE remote_id = ?", remoteId);
        const hasAudio = row.audio_url ? 1 : 0;
        if (known) {
          if (known.remote_audio !== hasAudio) db.runSync("UPDATE dictations SET remote_audio = ? WHERE id = ?", hasAudio, known.id);
          continue;
        }
        const createdAt = Date.parse(row.created_at) || Date.now();
        // The same dictation recorded by the bubble on this phone: link it instead of duplicating.
        const twin = db.getFirstSync(
          "SELECT id FROM dictations WHERE remote_id IS NULL AND text = ? AND ABS(created_at - ?) < 900000 LIMIT 1",
          row.translated_text,
          createdAt
        );
        if (twin) {
          db.runSync("UPDATE dictations SET remote_id = ?, remote_audio = ? WHERE id = ?", remoteId, hasAudio, twin.id);
          continue;
        }
        db.runSync(
          `INSERT OR IGNORE INTO dictations (id, created_at, updated_at, persona, output_language, transcript, text, status, audio_uri, word_count, source, remote_id, remote_audio)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'done', NULL, ?, 'cloud', ?, ?)`,
          `cloud-${remoteId}`,
          createdAt,
          Date.now(),
          PERSONAS.includes(row.persona) ? row.persona : "Other",
          LEGACY_LANGUAGE(row.language_code),
          row.original_text || null,
          row.translated_text,
          countWords(row.translated_text),
          remoteId,
          hasAudio
        );
        added += 1;
      }
    });
    if (rows.length < 200) break;
    before = rows[rows.length - 1].created_at;
  }
  if (added) notifyChange("dictations");
  return added;
}

// ---------------------------------------------------------------- hooks

export function useDictations(query) {
  const key = JSON.stringify(query || {});
  const [items, setItems] = useState(() => listDictations(query));
  useEffect(() => {
    setItems(listDictations(JSON.parse(key)));
    return subscribe((topic) => {
      if (topic === "dictations" || topic === "reset") setItems(listDictations(JSON.parse(key)));
    });
  }, [key]);
  return items;
}

export function useDictation(id) {
  const [item, setItem] = useState(() => getDictation(id));
  useEffect(() => {
    setItem(getDictation(id));
    return subscribe((topic) => {
      if (topic === "dictations") setItem(getDictation(id));
    });
  }, [id]);
  return item;
}

export function useStats() {
  const [stats, setStats] = useState(() => getStats());
  useEffect(
    () =>
      subscribe((topic) => {
        if (topic === "dictations" || topic === "reset") setStats(getStats());
      }),
    []
  );
  return stats;
}
