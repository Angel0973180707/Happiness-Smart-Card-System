/**
 * HSC 批次操作 GAS 函式 v1.0
 * 包含：批次交付查詢、批次更新、批次續約
 *
 * 步驟：
 * 1. GAS 新增檔案 BatchOperations.gs，貼入全部內容
 * 2. doPost 的 switch 加入以下三個 case：
 *
 *   case "adminGetCardsByReferrer": result = adminGetCardsByReferrer_(req); break;
 *   case "adminBatchUpdateCards":   result = adminBatchUpdateCards_(req);   break;
 *   case "adminBatchRenewCards":    result = adminBatchRenewCards_(req);    break;
 *
 * 3. 重新部署（新版本）
 */

// ─────────────────────────────────────────
// 📦 批次交付：查詢某負責人的所有員工卡
// ─────────────────────────────────────────
function adminGetCardsByReferrer_(params) {
  requireAdminKey_(params);

  var referrerId = String(params.referrer_id || "").trim().toUpperCase();
  if (!referrerId) throw new Error("referrer_id 為必填");

  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var sheet = ss.getSheetByName("card_db");
  if (!sheet) throw new Error("找不到 card_db");

  var data = sheet.getDataRange().getValues();
  var headers = data[0].map(function(h) { return String(h).trim(); });

  var idIdx       = headers.indexOf("id");
  var referrerIdx = headers.indexOf("referrer");
  var nameIdx     = headers.indexOf("name");
  var titleIdx    = headers.indexOf("title");
  var companyIdx  = headers.indexOf("company");
  var expiresIdx  = headers.indexOf("expires_at");
  var statusIdx   = headers.indexOf("status");

  var cards = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    if (String(row[referrerIdx] || "").trim().toUpperCase() !== referrerId) continue;
    if (String(row[statusIdx] || "").trim().toLowerCase() === "deleted") continue;
    cards.push({
      id:         String(row[idIdx]       || ""),
      name:       String(row[nameIdx]     || ""),
      title:      String(row[titleIdx]    || ""),
      company:    String(row[companyIdx]  || ""),
      expires_at: String(row[expiresIdx]  || ""),
    });
  }

  return { ok: true, cards: cards };
}

// ─────────────────────────────────────────
// ✏️ 批次更新名片資料
// ─────────────────────────────────────────
function adminBatchUpdateCards_(params) {
  requireAdminKey_(params);

  var cards = params.cards;
  if (!Array.isArray(cards) || !cards.length) throw new Error("cards 為空");

  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var sheet = ss.getSheetByName("card_db");
  if (!sheet) throw new Error("找不到 card_db");

  var data = sheet.getDataRange().getValues();
  var headers = data[0].map(function(h) { return String(h).trim(); });

  // 可更新的欄位清單
  var UPDATABLE = ["name","title","company","phone","email","line_id","avatar_url","color","style","paper"];
  var colIdx = {};
  headers.forEach(function(h, i) { colIdx[h] = i; });

  var results = [];

  cards.forEach(function(card) {
    var cardId = String(card.card_id || "").trim().toUpperCase();
    if (!cardId) { results.push({ card_id: cardId, ok: false, error: "card_id 為空" }); return; }

    // 找對應列
    var rowIdx = -1;
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][colIdx["id"]] || "").trim().toUpperCase() === cardId) {
        rowIdx = i; break;
      }
    }
    if (rowIdx === -1) { results.push({ card_id: cardId, ok: false, error: "找不到此卡號" }); return; }

    try {
      UPDATABLE.forEach(function(field) {
        var val = String(card[field] || "").trim();
        if (!val) return; // 空值不更新
        var col = colIdx[field];
        if (col === undefined) return;
        sheet.getRange(rowIdx + 1, col + 1).setValue(val);
        data[rowIdx][col] = val; // 更新本地快取
      });
      // 清快取
      try { CacheService.getScriptCache().remove("card_" + cardId); } catch(_) {}
      results.push({ card_id: cardId, name: card.name || data[rowIdx][colIdx["name"]], ok: true });
    } catch(err) {
      results.push({ card_id: cardId, ok: false, error: err.message });
    }
  });

  return { ok: true, results: results };
}

// ─────────────────────────────────────────
// 🔄 批次續約（延長 365 天）
// ─────────────────────────────────────────
function adminBatchRenewCards_(params) {
  requireAdminKey_(params);

  var cards = params.cards;
  if (!Array.isArray(cards) || !cards.length) throw new Error("cards 為空");

  var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  var cardSheet = ss.getSheetByName("card_db");
  var paymentSheet = ss.getSheetByName("payment_db");
  if (!cardSheet) throw new Error("找不到 card_db");

  var data = cardSheet.getDataRange().getValues();
  var headers = data[0].map(function(h) { return String(h).trim(); });
  var colIdx = {};
  headers.forEach(function(h, i) { colIdx[h] = i; });

  // payment_db 欄位
  var payHeaders = paymentSheet ? paymentSheet.getRange(1,1,1,paymentSheet.getLastColumn()).getValues()[0].map(function(h){return String(h).trim();}) : [];
  var payColIdx = {};
  payHeaders.forEach(function(h, i) { payColIdx[h] = i; });

  var results = [];
  var now = new Date();

  cards.forEach(function(card) {
    var cardId = String(card.card_id || "").trim().toUpperCase();
    if (!cardId) { results.push({ card_id: cardId, ok: false, error: "card_id 為空" }); return; }

    var rowIdx = -1;
    for (var i = 1; i < data.length; i++) {
      if (String(data[i][colIdx["id"]] || "").trim().toUpperCase() === cardId) {
        rowIdx = i; break;
      }
    }
    if (rowIdx === -1) { results.push({ card_id: cardId, ok: false, error: "找不到此卡號" }); return; }

    try {
      // 計算新到期日（從現有到期日 or 今天，取較大值，再加 365 天）
      var currentExpiry = data[rowIdx][colIdx["expires_at"]];
      var baseDate = currentExpiry ? new Date(currentExpiry) : now;
      if (baseDate < now) baseDate = now;
      var newExpiry = new Date(baseDate.getFullYear() + 1, baseDate.getMonth(), baseDate.getDate());
      var newExpiryStr = Utilities.formatDate(newExpiry, "Asia/Taipei", "yyyy-MM-dd");

      // 更新 card_db
      cardSheet.getRange(rowIdx + 1, colIdx["expires_at"] + 1).setValue(newExpiryStr);
      if (colIdx["status"] !== undefined) cardSheet.getRange(rowIdx + 1, colIdx["status"] + 1).setValue("active");

      // 寫入 payment_db 記錄（如果有 payment_db）
      if (paymentSheet && payHeaders.length) {
        var payRow = new Array(payHeaders.length).fill("");
        function setPay(f, v) { if (payColIdx[f] !== undefined) payRow[payColIdx[f]] = v; }
        setPay("payment_id",  "PAY_" + cardId + "_" + now.getTime());
        setPay("card_id",     cardId);
        setPay("amount",      card.price || 0);
        setPay("type",        "renewal");
        setPay("status",      "paid");
        setPay("source",      "admin_batch");
        setPay("created_at",  now.toISOString());
        setPay("confirmed_at",now.toISOString());
        setPay("new_expires_at", newExpiryStr);
        paymentSheet.appendRow(payRow);
      }

      // 清快取
      try { CacheService.getScriptCache().remove("card_" + cardId); } catch(_) {}

      var cardName = String(data[rowIdx][colIdx["name"]] || "");
      results.push({ card_id: cardId, name: cardName, ok: true, new_expires_at: newExpiryStr });
    } catch(err) {
      results.push({ card_id: cardId, ok: false, error: err.message });
    }
  });

  return { ok: true, results: results };
}

// ─────────────────────────────────────────
// 💳 批次直接確認付款
// params: { cards: [{card_id, amount, note}], admin_key }
// ─────────────────────────────────────────
function adminBatchDirectConfirmPayment_(params) {
  requireAdminKey_(params);

  var cards = params.cards;
  if (!Array.isArray(cards) || !cards.length) throw new Error("cards 為空");

  var results = [];

  cards.forEach(function(card) {
    var cardId = String(card.card_id || "").trim().toUpperCase();
    if (!cardId) { results.push({ card_id: cardId, ok: false, error: "card_id 為空" }); return; }
    try {
      var res = adminDirectConfirmPayment_({
        admin_key:   params.admin_key,
        cardId:      cardId,
        amount:      Number(card.amount) || 0,
        note:        String(card.note || "批次確認付款"),
        paymentType: "first_payment"
      });
      results.push({ card_id: cardId, ok: res.ok !== false, error: res.error || "" });
    } catch(err) {
      results.push({ card_id: cardId, ok: false, error: err.message });
    }
  });

  // 清快取
  try {
    CacheService.getScriptCache().removeAll([
      "hsc:sheet_rows:card_db",
      "hsc:sheet_rows:payment_db",
      "hsc:sheet_rows:payment_inbox_db"
    ]);
  } catch(_) {}

  return { ok: true, results: results };
}

// ─────────────────────────────────────────
// 📅 批次對齊到期日（草案，待 Angel + Angel-X 審核後才部署）
// params: {
//   admin_key,
//   card_ids: ["TW0201", ...],
//   target_date: "2027-12-31",      // 設成當天 23:59:59（台北時間）
//   dry_run: true|false,            // true = 只預覽，不寫入
//   allow_shorten: false,           // 原到期日晚於目標日時，預設「不縮短」（跳過）
//   allow_blank: false              // 原本沒有到期日（多半是未付款／測試卡），預設跳過
// }
// 寫入：card_db.expires_at；若已開無限更新，同步 update_unlimited_expires_at
// 留痕：ops_log_db 一筆彙總（含每張卡 舊→新），並清每張卡的公開快取
// ─────────────────────────────────────────
function adminBatchAlignExpiry_(params) {
  requireAdminKey_(params);

  var targetDateText = sanitizeText_(params.target_date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDateText)) throw new Error("target_date 格式要是 yyyy-MM-dd");
  var targetIso = targetDateText + "T23:59:59";
  var targetDate = toDateSafe_(targetIso);
  if (!targetDate) throw new Error("target_date 無法解析");
  if (targetDate.getTime() < Date.now()) throw new Error("目標日期不能早於今天");

  var rawIds = Array.isArray(params.card_ids) ? params.card_ids : [];
  var seen = {};
  var cardIds = [];
  rawIds.forEach(function(x) {
    var id = String(x || "").trim().toUpperCase();
    if (id && !seen[id]) { seen[id] = true; cardIds.push(id); }
  });
  if (!cardIds.length) throw new Error("card_ids 為空");
  if (cardIds.length > 500) throw new Error("一次最多 500 張");

  var dryRun = params.dry_run !== false && params.dry_run !== "false";
  var allowShorten = params.allow_shorten === true || params.allow_shorten === "true";
  var allowBlank = params.allow_blank === true || params.allow_blank === "true";

  var lock = null;
  if (!dryRun) {
    lock = LockService.getScriptLock();
    try { lock.waitLock(30000); } catch (lockErr) { throw new Error("系統忙碌（可能有付款或續約正在處理），請稍後再試。"); }
  }

  try {
    var ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    var sheet = ss.getSheetByName("card_db");
    if (!sheet) throw new Error("找不到 card_db");
    var data = sheet.getDataRange().getValues();
    var headers = data[0].map(function(h) { return String(h).trim(); });
    var col = {};
    headers.forEach(function(h, i) { col[h] = i; });
    ["id", "expires_at"].forEach(function(f) { if (col[f] === undefined) throw new Error("card_db 缺少欄位 " + f); });

    var rowById = {};
    for (var i = 1; i < data.length; i++) {
      var rid = String(data[i][col["id"]] || "").trim().toUpperCase();
      if (rid && rowById[rid] === undefined) rowById[rid] = i;
    }

    function cellText(rowIdx, field) {
      if (col[field] === undefined) return "";
      var v = data[rowIdx][col[field]];
      if (v instanceof Date) return toIso_(v);
      return String(v == null ? "" : v).trim();
    }

    var results = [];
    var changedLines = [];
    var nowIso = nowIso_();

    cardIds.forEach(function(cardId) {
      var rowIdx = rowById[cardId];
      if (rowIdx === undefined) { results.push({ card_id: cardId, ok: false, action: "error", error: "找不到此卡號" }); return; }

      var name = cellText(rowIdx, "name");
      var oldText = cellText(rowIdx, "expires_at");
      var oldDate = oldText ? toDateSafe_(oldText) : null;
      var diffDays = oldDate ? Math.round((targetDate.getTime() - oldDate.getTime()) / 86400000) : null;
      var base = { card_id: cardId, name: name, old_expires_at: oldText, new_expires_at: targetIso, diff_days: diffDays };

      var action;
      if (!oldText) action = allowBlank ? "set" : "skip_blank";
      else if (!oldDate) action = "skip_unparsable";
      else if (oldText.slice(0, 10) === targetDateText) action = "same";
      else if (oldDate.getTime() > targetDate.getTime()) action = allowShorten ? "shorten" : "skip_later";
      else action = "extend";
      base.action = action;

      var willWrite = (action === "extend" || action === "shorten" || action === "set");
      if (!willWrite) { base.ok = true; base.new_expires_at = oldText; results.push(base); return; }
      if (dryRun) { base.ok = true; results.push(base); return; }

      try {
        var r = rowIdx + 1;
        sheet.getRange(r, col["expires_at"] + 1).setValue(targetIso);
        var unlimited = cellText(rowIdx, "update_unlimited_enabled").toUpperCase() === "TRUE";
        if (unlimited && col["update_unlimited_expires_at"] !== undefined) {
          sheet.getRange(r, col["update_unlimited_expires_at"] + 1).setValue(targetIso);
        }
        // 原本已過期被標記 expired_at 的，延長後清掉
        if (col["expired_at"] !== undefined && cellText(rowIdx, "expired_at")) {
          sheet.getRange(r, col["expired_at"] + 1).setValue("");
        }
        // 因過期被系統標成 expired 的，延長後恢復 active（手動停用 inactive/locked 不動）
        if (col["status"] !== undefined && cellText(rowIdx, "status") === "expired" && targetDate.getTime() > Date.now()) {
          sheet.getRange(r, col["status"] + 1).setValue("active");
        }
        if (col["updated_at"] !== undefined) sheet.getRange(r, col["updated_at"] + 1).setValue(nowIso);
        try { invalidateCardPublicCache_(cardId); } catch (_) {}
        base.ok = true;
        changedLines.push(cardId + " " + (oldText || "(空)") + "→" + targetIso + (unlimited ? " +無限更新同步" : ""));
      } catch (err) {
        base.ok = false; base.error = err.message;
      }
      results.push(base);
    });

    if (!dryRun) {
      try { clearSheetRowCache_("card_db"); } catch (_) {}
      if (changedLines.length) {
        writeOpsLog_({
          module: "card",
          action: "adminBatchAlignExpiry",
          target_id: "batch:" + changedLines.length,
          before_status: "",
          after_status: targetIso,
          operator: "admin",
          note: "批次對齊到期日 " + targetDateText + "（allow_shorten=" + allowShorten + ", allow_blank=" + allowBlank + "）\n" + changedLines.join("\n")
        });
      }
    }

    var summary = {};
    results.forEach(function(x) { summary[x.action] = (summary[x.action] || 0) + 1; });

    return { ok: true, version: HSC_VERSION, action: "adminBatchAlignExpiry", dry_run: dryRun, target_expires_at: targetIso, summary: summary, results: results };
  } finally {
    if (lock) { try { lock.releaseLock(); } catch (_) {} }
  }
}
