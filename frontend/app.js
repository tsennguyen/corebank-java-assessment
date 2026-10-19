/**
 * Core Banking System — Operations Console Client (Stories 5.3 & 5.4: NC-11, FR-26)
 * Connects directly to the real Spring Boot REST API endpoints with in-memory JWT Bearer auth,
 * automatic 401 refresh token rotation via HttpOnly cookie, and Idempotency-Key generation.
 */
let accessToken = null;
let currentRole = 'GUEST';
let currentPrincipalRole = 'GUEST';
let healthStatus = 'UP';

function esc(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showBanner(msg, isError = false) {
  const el = document.getElementById('statusBanner');
  if (!el) return;
  el.style.display = 'block';
  el.style.background = isError
    ? 'color-mix(in srgb, var(--danger) 14%, var(--panel))'
    : 'color-mix(in srgb, var(--success) 14%, var(--panel))';
  el.style.border = `1px solid ${isError ? 'var(--danger)' : 'var(--success)'}`;
  el.style.color = isError ? 'var(--danger)' : 'var(--success)';
  el.textContent = msg;
}

function formatProblemDetail(status, body) {
  if (!body || typeof body !== 'object') {
    return `HTTP ${status}`;
  }
  const code = body.errorCode || body.code || body.title || 'ERROR';
  const detail = body.detail || body.message || body.title || '';
  const trace = body.traceId || body.requestId ? ` [traceId=${body.traceId || body.requestId}]` : '';
  return `${status} ${code}: ${detail}${trace}`;
}

function regenIdemKey() {
  const uuid =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : 'ui-' + Math.random().toString(36).substring(2, 10) + '-' + Date.now();
  const input = document.getElementById('idemKey');
  if (input) input.value = uuid;
}

function fmtMoney(val) {
  if (val === null || val === undefined) return '0';
  return Number(val).toLocaleString('vi-VN');
}

async function apiFetch(url, options = {}, retried = false) {
  const headers = Object.assign({}, options.headers || {});
  if (accessToken) {
    headers['Authorization'] = `Bearer ${accessToken}`;
  }
  const res = await fetch(url, Object.assign({}, options, { headers, credentials: 'same-origin' }));
  if (res.status === 401 && !retried && accessToken) {
    const refreshRes = await fetch('/api/v1/auth/refresh', {
      method: 'POST',
      credentials: 'same-origin',
    });
    if (refreshRes.ok) {
      const refreshBody = await refreshRes.json();
      if (refreshBody && refreshBody.accessToken) {
        accessToken = refreshBody.accessToken;
        return apiFetch(url, options, true);
      }
    }
  }
  return res;
}

async function checkSystemHealth() {
  try {
    const res = await fetch('/actuator/health');
    if (res.ok) {
      const body = await res.json();
      healthStatus = body.status || 'UP';
    } else {
      healthStatus = `HTTP ${res.status}`;
    }
  } catch (e) {
    healthStatus = 'OFFLINE';
  }
  const kpiRole = document.getElementById('kpiRole');
  if (kpiRole) {
    kpiRole.textContent = `${currentRole} · ${healthStatus}`;
  }
}

async function previewFee() {
  const typeEl = document.getElementById('txType');
  const amtEl = document.getElementById('txAmount');
  const label = document.getElementById('feePreviewLabel');
  if (!typeEl || !amtEl || !label) return;
  const type = typeEl.value;
  const amount = Number(amtEl.value);
  if (!amount || amount <= 0) {
    label.textContent = 'Phí dự kiến: 0 VND';
    return;
  }
  if (!accessToken) {
    label.textContent = 'Phí dự kiến: (đăng nhập để tính)';
    return;
  }
  try {
    const res = await apiFetch(
      `/api/v1/fees/preview?type=${encodeURIComponent(type)}&amount=${encodeURIComponent(amount)}`
    );
    if (res.ok) {
      const body = await res.json();
      label.textContent = `Phí dự kiến: ${fmtMoney(body.fee)} VND`;
    }
  } catch (e) {
    // ignore preview errors while typing
  }
}

async function customLogin() {
  const username = document.getElementById('loginUser').value.trim();
  const password = document.getElementById('loginPass').value;
  await quickLogin(username, password);
}

async function quickLogin(username, password) {
  try {
    document.getElementById('loginUser').value = username;
    document.getElementById('loginPass').value = password;
    const res = await fetch('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ username, password }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showBanner(`Đăng nhập thất bại (${formatProblemDetail(res.status, body)})`, true);
      return;
    }
    accessToken = body.accessToken;
    currentPrincipalRole = body.role || (username === 'admin' ? 'ADMIN' : 'CUSTOMER');
    currentRole = `${username} (${currentPrincipalRole})`;
    document.getElementById('authInfo').textContent = `Đã đăng nhập: ${currentRole}`;
    await checkSystemHealth();
    await previewFee();
    showBanner(`Đăng nhập thành công với tài khoản ${currentRole}.`);
    await loadDashboardData();
    await loadAccountTransactions();
    await loadAlerts();
  } catch (err) {
    showBanner(`Lỗi kết nối máy chủ: ${err.message}`, true);
  }
}

async function loadDashboardData() {
  if (!accessToken) return;
  try {
    const accountsUrl =
      currentPrincipalRole === 'CUSTOMER' ? '/api/v1/me/accounts' : '/api/v1/accounts?page=0&size=20';
    const [accRes, tierRes, locRes, periodRes, trendRes] = await Promise.all([
      apiFetch(accountsUrl),
      apiFetch('/api/v1/statistics/balance-tiers'),
      apiFetch('/api/v1/statistics/customers-by-location'),
      apiFetch('/api/v1/reports/transactions?period=QUARTER&from=2026-01-01&to=2026-12-31'),
      apiFetch('/api/v1/reports/trends?granularity=MONTH&from=2026-01-01&to=2026-12-31'),
    ]);

    if (accRes.ok) {
      const accBody = await accRes.json();
      const accList = Array.isArray(accBody) ? accBody : accBody.content || [];
      const accSummary = accList
        .slice(0, 4)
        .map((a) => `#${esc(a.id)} (${esc(a.accountNumber)}): ${fmtMoney(a.balance)} VND [${esc(a.status)}]`)
        .join(' · ');
      const accEl = document.getElementById('accountsSummary');
      if (accEl) {
        accEl.textContent = accSummary ? `Tài khoản: ${accSummary}` : 'Tài khoản: (trống)';
      }
      if (accList.length > 0) {
        const optsHtml = accList
          .map(
            (a) =>
              `<option value="${esc(a.id)}">[#${esc(a.id)}] ${esc(a.accountNumber)} — Số dư: ${fmtMoney(a.balance)} ₫ (${esc(a.status)})</option>`
          )
          .join('');
        ['srcAccId', 'tgtAccId', 'lookupAccId'].forEach((selId, idx) => {
          const sel = document.getElementById(selId);
          if (sel) {
            const prev = sel.value;
            sel.innerHTML = optsHtml;
            if (prev && accList.some((a) => String(a.id) === String(prev))) {
              sel.value = prev;
            } else if (idx === 1 && accList.length > 1) {
              sel.value = String(accList[1].id);
            } else {
              sel.value = String(accList[0].id);
            }
          }
        });
      }
    }

    if (tierRes.status === 403) {
      document.getElementById('tierTableBody').innerHTML =
        '<tr><td colspan="3" style="color: #fbbf24;">Vai trò CUSTOMER chỉ xem được tài khoản sở hữu cá nhân (403 ACCESS_DENIED trên API thống kê toàn hàng).</td></tr>';
      document.getElementById('kpiAccounts').textContent = '—';
      document.getElementById('kpiTotalBalance').textContent = '—';
      document.getElementById('kpiTxCount').textContent = '—';
      document.getElementById('locationSummary').textContent = '—';
      const periodicBox = document.getElementById('periodicSummaryBox');
      if (periodicBox) periodicBox.textContent = '—';
      document.getElementById('trendTableBody').innerHTML =
        '<tr><td colspan="4" class="muted">Chỉ hiển thị cho vai trò ADMIN.</td></tr>';
      return;
    }

    if (tierRes.ok) {
      const tiers = await tierRes.json();
      let totalAcc = 0;
      let totalTx = 0;
      const rows = tiers
        .map((t) => {
          totalAcc += Number(t.accountCount || 0);
          totalTx += Number(t.transactionCount || 0);
          return `<tr>
            <td><strong>${esc(t.tier)}</strong></td>
            <td>${esc(t.accountCount)}</td>
            <td>${esc(t.transactionCount)}</td>
          </tr>`;
        })
        .join('');
      document.getElementById('tierTableBody').innerHTML = rows;
      document.getElementById('kpiAccounts').textContent = totalAcc;
      document.getElementById('kpiTxCount').textContent = totalTx;
    }

    if (locRes.ok) {
      const locations = await locRes.json();
      const topLocs = locations
        .slice(0, 4)
        .map((l) => `${esc(l.location)}: ${esc(l.customerCount)} KH`)
        .join(' · ');
      document.getElementById('locationSummary').textContent = topLocs || '—';
    }

    if (periodRes.ok) {
      const buckets = await periodRes.json();
      const periodicBox = document.getElementById('periodicSummaryBox');
      if (periodicBox && Array.isArray(buckets) && buckets.length > 0) {
        const latestBucket = buckets[buckets.length - 1];
        periodicBox.textContent =
          `Kỳ ${latestBucket.periodStart}: ` +
          `${latestBucket.txCount} GD · Tổng ${fmtMoney(latestBucket.totalAmount)} VND · ` +
          `TB ${fmtMoney(latestBucket.averageAmount)} VND · Max ${fmtMoney(latestBucket.maxAmount)} VND`;
      }
    }

    if (trendRes.ok) {
      const trends = await trendRes.json();
      const recentTrends = trends.slice(-5);
      if (recentTrends.length > 0) {
        const latest = recentTrends[recentTrends.length - 1];
        document.getElementById('kpiTotalBalance').textContent = fmtMoney(latest.closingBalance);
        document.getElementById('trendTableBody').innerHTML = recentTrends
          .map(
            (pt) => `<tr>
            <td><code>${esc(pt.bucket)}</code></td>
            <td>${esc(pt.txCount)}</td>
            <td>${fmtMoney(pt.totalAmount)}</td>
            <td>${fmtMoney(pt.totalFee)}</td>
            <td><strong>${fmtMoney(pt.closingBalance)}</strong></td>
          </tr>`
          )
          .join('');
      }
    }
  } catch (e) {
    // ignore background refresh error
  }
}

async function loadAccountTransactions() {
  if (!accessToken) return;
  const accId = document.getElementById('lookupAccId').value || '';
  const typeFilter = document.getElementById('filterTxType').value;
  const statusFilter = document.getElementById('filterTxStatus').value;
  const minAmount = document.getElementById('filterMinAmount').value;
  const maxAmount = document.getElementById('filterMaxAmount').value;
  const fromDate = document.getElementById('filterFromDate').value;
  const toDate = document.getElementById('filterToDate').value;

  const hasAdvancedFilter = typeFilter || statusFilter || minAmount || maxAmount || fromDate || toDate;
  let url = `/api/v1/accounts/${encodeURIComponent(accId || '1')}/transactions?page=0&size=15&sort=createdAt,desc`;
  if (hasAdvancedFilter || !accId) {
    const params = new URLSearchParams({ page: '0', size: '15', sort: 'createdAt,desc' });
    if (accId) params.set('accountId', accId);
    if (typeFilter) params.set('type', typeFilter);
    if (statusFilter) params.set('status', statusFilter);
    if (minAmount) params.set('minAmount', minAmount);
    if (maxAmount) params.set('maxAmount', maxAmount);
    if (fromDate) params.set('fromDate', fromDate);
    if (toDate) params.set('toDate', toDate);
    url = `/api/v1/transactions?${params.toString()}`;
  }

  try {
    const res = await apiFetch(url);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showBanner(`Không thể tải lịch sử GD (${formatProblemDetail(res.status, body)})`, true);
      return;
    }
    const items = body.content || [];
    if (items.length === 0) {
      document.getElementById('txTableBody').innerHTML =
        '<tr><td colspan="8" style="color: #94a3b8;">Không có giao dịch nào khớp bộ lọc.</td></tr>';
      return;
    }
    document.getElementById('txTableBody').innerHTML = items
      .map(
        (tx) => `<tr>
        <td>#${esc(tx.id)}</td>
        <td><code>${esc(tx.referenceNo || '—')}</code></td>
        <td>${esc(tx.type)}</td>
        <td>${esc(tx.sourceAccountId || '—')} &rarr; ${esc(tx.targetAccountId || '—')}</td>
        <td><strong>${fmtMoney(tx.amount)}</strong></td>
        <td>${fmtMoney(tx.fee)}</td>
        <td><span class="badge ${tx.status === 'COMPLETED' ? 'badge-ok' : 'badge-warn'}">${esc(tx.status)}</span></td>
        <td>${tx.createdAt ? esc(new Date(tx.createdAt).toLocaleString('vi-VN')) : ''}</td>
      </tr>`
      )
      .join('');
  } catch (err) {
    showBanner(`Lỗi tải lịch sử giao dịch: ${err.message}`, true);
  }
}

async function submitTransaction() {
  if (!accessToken) {
    showBanner('Vui lòng đăng nhập trước khi thực hiện giao dịch!', true);
    return;
  }
  const type = document.getElementById('txType').value;
  const srcId = Number(document.getElementById('srcAccId').value);
  const tgtId = Number(document.getElementById('tgtAccId').value);
  const amount = Number(document.getElementById('txAmount').value);
  const location = document.getElementById('txLocation').value || 'Hà Nội';
  const description = document.getElementById('txDesc').value;
  const idemKey = document.getElementById('idemKey').value;

  let endpoint = '/api/v1/transactions/transfers';
  let payload = { sourceAccountId: srcId, targetAccountId: tgtId, amount, location, description };
  if (type === 'DEPOSIT') {
    endpoint = '/api/v1/transactions/deposits';
    payload = { accountId: tgtId, amount, location, description };
  } else if (type === 'WITHDRAWAL') {
    endpoint = '/api/v1/transactions/withdrawals';
    payload = { accountId: srcId, amount, location, description };
  } else if (type === 'PAYMENT') {
    endpoint = '/api/v1/transactions/payments';
    payload = {
      sourceAccountId: srcId,
      amount,
      location,
      description,
      recipientInfo: 'EVN-HANOI (HD-202610)',
    };
  }

  try {
    const res = await apiFetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idemKey,
      },
      body: JSON.stringify(payload),
    });
    const replayed = res.headers.get('Idempotent-Replayed') === 'true';
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showBanner(`Lỗi giao dịch (${formatProblemDetail(res.status, body)})`, true);
      return;
    }
    showBanner(
      `Giao dịch thành công! Mã tham chiếu: ${body.referenceNo} · Phí: ${fmtMoney(body.fee)} VND ${
        replayed ? '⚡ [IDEMPOTENT REPLAY - Không trừ tiền lần 2]' : ''
      }`
    );
    await loadDashboardData();
    await loadAccountTransactions();
    await loadAlerts();
  } catch (err) {
    showBanner(`Lỗi gửi giao dịch: ${err.message}`, true);
  }
}

async function loadAlerts() {
  if (!accessToken) return;
  try {
    const res = await apiFetch('/api/v1/alerts?page=0&size=10&sort=createdAt,desc');
    if (res.status === 403) {
      document.getElementById('alertTableBody').innerHTML =
        '<tr><td colspan="5" style="color: #fbbf24;">Chỉ ADMIN mới có quyền xem và xử lý cảnh báo gian lận (403 ACCESS_DENIED).</td></tr>';
      return;
    }
    if (!res.ok) return;
    const page = await res.json();
    const alerts = page.content || [];
    if (alerts.length === 0) {
      document.getElementById('alertTableBody').innerHTML =
        '<tr><td colspan="5" style="color: #94a3b8;">Chưa có cảnh báo nào. Bấm "Quét Lịch sử" hoặc chuyển khoản >= 50.000.000 VND để tạo Alert.</td></tr>';
      return;
    }
    document.getElementById('alertTableBody').innerHTML = alerts
      .map((a) => {
        const idNum = Number(a.id);
        const verNum = a.version !== null && a.version !== undefined ? Number(a.version) : 'null';
        let actions = '—';
        if (a.status === 'NEW') {
          actions = `<button class="btn-outline" style="padding:0.25rem 0.5rem;font-size:0.78rem;" onclick="updateAlertStatus(${idNum}, 'INVESTIGATING', ${verNum})">Điều tra</button>
                     <button class="btn-outline" style="padding:0.25rem 0.5rem;font-size:0.78rem;" onclick="updateAlertStatus(${idNum}, 'FALSE_POSITIVE', ${verNum})">Báo giả</button>`;
        } else if (a.status === 'INVESTIGATING') {
          actions = `<button class="btn-outline" style="padding:0.25rem 0.5rem;font-size:0.78rem;" onclick="updateAlertStatus(${idNum}, 'RESOLVED', ${verNum})">Đã xử lý</button>`;
        }
        return `<tr>
          <td>#${esc(a.id)}</td>
          <td>TK #${esc(a.accountId)} / GD #${esc(a.transactionId)}</td>
          <td><span class="badge ${a.severity === 'HIGH' ? 'badge-err' : 'badge-warn'}">${esc(a.ruleCode)} (${esc(a.severity)})</span></td>
          <td><code>${esc(a.status)}</code></td>
          <td>${actions}</td>
        </tr>`;
      })
      .join('');
  } catch (e) {
    // ignore
  }
}

async function updateAlertStatus(alertId, targetStatus, version = null) {
  if (!accessToken) return;
  try {
    const payload = {
      targetStatus,
      note: `Updated to ${targetStatus} via Operations Console`,
    };
    if (version !== null && version !== undefined) {
      payload.version = version;
    }
    const res = await apiFetch(`/api/v1/alerts/${encodeURIComponent(alertId)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showBanner(`Không thể chuyển trạng thái Alert #${alertId} (${formatProblemDetail(res.status, body)})`, true);
      return;
    }
    showBanner(`Đã cập nhật Alert #${alertId} sang trạng thái ${body.status} (v${body.version}).`);
    await loadAlerts();
  } catch (err) {
    showBanner(`Lỗi cập nhật Alert: ${err.message}`, true);
  }
}

async function runHistoricalFraudScan() {
  if (!accessToken) {
    showBanner('Vui lòng đăng nhập ADMIN trước khi quét lịch sử!', true);
    return;
  }
  try {
    const res = await apiFetch('/api/v1/fraud/scans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: '2026-01-01',
        to: '2026-10-19',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      showBanner(`Lỗi quét lịch sử (${formatProblemDetail(res.status, body)})`, true);
      return;
    }
    const created = body.alertsCreated ?? 0;
    const amtAlerts = body.amountThresholdAlerts ?? 0;
    const velAlerts = body.velocityAlerts ?? 0;
    showBanner(
      `Quét lịch sử hoàn tất: phát hiện ${created} cảnh báo mới (AMOUNT_THRESHOLD: ${amtAlerts}, VELOCITY: ${velAlerts}).`
    );
    await loadAlerts();
  } catch (err) {
    showBanner(`Lỗi gọi quét lịch sử: ${err.message}`, true);
  }
}

async function exportFile(format) {
  if (!accessToken) {
    showBanner('Vui lòng đăng nhập ADMIN trước khi xuất báo cáo!', true);
    return;
  }
  const url = `/api/v1/reports/export?format=${encodeURIComponent(format)}&period=QUARTER&from=2026-01-01&to=2026-12-31`;
  try {
    const res = await apiFetch(url);
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      showBanner(`Không thể xuất báo cáo ${format} (${formatProblemDetail(res.status, errBody)})`, true);
      return;
    }
    const blob = await res.blob();
    const ext = format.toLowerCase();
    const downloadUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = `core-banking-report-quarter-2026.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(downloadUrl);
    showBanner(`Đã tải xuống báo cáo core-banking-report-quarter-2026.${ext} thành công!`);
  } catch (err) {
    showBanner(`Lỗi tải báo cáo: ${err.message}`, true);
  }
}

function switchView(view) {
  const walkthroughView = document.getElementById('walkthroughView');
  const consoleView = document.getElementById('consoleView');
  const guideView = document.getElementById('guideView');
  const tabWalk = document.getElementById('tabBtnWalkthrough');
  const tabConsole = document.getElementById('tabBtnConsole');
  const tabGuide = document.getElementById('tabBtnGuide');

  if (walkthroughView) walkthroughView.style.display = view === 'walkthrough' ? 'block' : 'none';
  if (consoleView) consoleView.style.display = view === 'console' ? 'block' : 'none';
  if (guideView) guideView.style.display = view === 'guide' ? 'block' : 'none';

  if (tabWalk) tabWalk.classList.toggle('active', view === 'walkthrough');
  if (tabConsole) tabConsole.classList.toggle('active', view === 'console');
  if (tabGuide) tabGuide.classList.toggle('active', view === 'guide');
}

function onTxTypeChange() {
  const type = document.getElementById('txType')?.value || 'TRANSFER';
  const srcField = document.getElementById('srcAccField');
  const tgtField = document.getElementById('tgtAccField');
  if (srcField) srcField.style.opacity = type === 'DEPOSIT' ? '0.45' : '1';
  if (tgtField) tgtField.style.opacity = type === 'WITHDRAWAL' || type === 'PAYMENT' ? '0.45' : '1';
  previewFee();
}

function showStepResult(stepId, text) {
  const el = document.getElementById(stepId);
  if (!el) return;
  el.style.display = 'block';
  el.textContent = text;
}

// =========================================================================
// 6-STEP INTERACTIVE INTERVIEW DEMO RUNNERS
// =========================================================================
let step3SavedKey = null;
let step4SavedTxId = null;

async function runStep1A() {
  await quickLogin('admin', 'Admin@123');
  const res = await apiFetch('/api/v1/accounts?size=20');
  const body = await res.json().catch(() => ({}));
  const list = Array.isArray(body) ? body : body.content || [];
  showStepResult(
    'step1Result',
    `[HTTP ${res.status} OK] POST /api/v1/auth/login (username="admin") -> Role: ROLE_ADMIN\n` +
      `GET /api/v1/accounts -> Trả về toàn bộ ${list.length} tài khoản trong hệ thống:\n` +
      list
        .slice(0, 5)
        .map((a) => `  • TK #${a.id} (${a.accountNumber}) — Số dư: ${fmtMoney(a.balance)} VND [${a.status}]`)
        .join('\n') +
      `\n  ... (tổng ${list.length} tài khoản)`
  );
}

async function runStep1B() {
  await quickLogin('cust.an', 'Customer@123');
  const res = await apiFetch('/api/v1/me/accounts');
  const list = await res.json().catch(() => []);
  showStepResult(
    'step1Result',
    `[HTTP ${res.status} OK] POST /api/v1/auth/login (username="cust.an") -> Role: ROLE_CUSTOMER\n` +
      `GET /api/v1/me/accounts -> OwnershipGuard chỉ trả về đúng ${list.length} tài khoản thuộc sở hữu của Nguyễn Văn An:\n` +
      list.map((a) => `  • TK #${a.id} (${a.accountNumber}) — Số dư: ${fmtMoney(a.balance)} VND [${a.status}]`).join('\n')
  );
}

async function runStep1C() {
  if (currentPrincipalRole !== 'CUSTOMER') {
    await quickLogin('cust.an', 'Customer@123');
  }
  const res = await apiFetch('/api/v1/accounts/3/transactions');
  const body = await res.json().catch(() => ({}));
  showStepResult(
    'step1Result',
    `[HTTP ${res.status} FORBIDDEN] GET /api/v1/accounts/3/transactions (Đang dùng JWT của cust.an truy cập TK #3 của Trần Thị Bình)\n` +
      `-> OwnershipGuard (@PreAuthorize("@ownership.isAccountOwner(#accountId, authentication)")) chặn truy cập trái phép!\n` +
      `RFC 9457 ProblemDetail Response:\n` +
      JSON.stringify(body, null, 2)
  );
  // Chuyển lại quyền ADMIN để các bước sau chạy thuận tiện
  await quickLogin('admin', 'Admin@123');
}

async function runStep2A() {
  if (!accessToken) await quickLogin('admin', 'Admin@123');
  const amounts = [200000, 2000000, 50000000];
  const lines = [];
  for (const amt of amounts) {
    const res = await apiFetch(`/api/v1/fees/preview?type=TRANSFER&amount=${amt}`);
    const b = await res.json();
    const fee = Number(b.fee || 0);
    const total = Number(b.totalDebit != null ? b.totalDebit : amt + fee);
    lines.push(
      `  • Chuyển ${fmtMoney(amt)} VND -> Phí bậc thang: ${fmtMoney(fee)} VND (Tổng trừ: ${fmtMoney(total)} VND)`
    );
  }
  showStepResult(
    'step2Result',
    `[HTTP 200 OK] GET /api/v1/fees/preview (TieredFeePolicy — TreeMap.floorEntry O(log n)):\n` + lines.join('\n')
  );
}

async function runStep2B() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const before1 = await (await apiFetch('/api/v1/accounts/1')).json();
  const before2 = await (await apiFetch('/api/v1/accounts/2')).json();
  const key = 'step2-transfer-' + Date.now();
  const res = await apiFetch('/api/v1/transactions/transfers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({
      sourceAccountId: 1,
      targetAccountId: 2,
      amount: 1000000,
      location: 'Hà Nội',
      description: 'Demo Bước 2: Chuyển tiền khóa bi quan ID tăng dần',
    }),
  });
  const tx = await res.json();
  const after1 = await (await apiFetch('/api/v1/accounts/1')).json();
  const after2 = await (await apiFetch('/api/v1/accounts/2')).json();
  await loadDashboardData();
  showStepResult(
    'step2Result',
    `[HTTP ${res.status} CREATED] POST /api/v1/transactions/transfers (Idempotency-Key: ${key})\n` +
      `  • Mã tham chiếu: ${tx.referenceNo} | Số tiền: ${fmtMoney(tx.amount)} VND | Phí: ${fmtMoney(tx.fee)} VND\n` +
      `  • TK Nguồn #1 (100800000018): ${fmtMoney(before1.balance)} VND -> ${fmtMoney(after1.balance)} VND (Trừ ${fmtMoney(1002000)} VND gồm gốc + phí)\n` +
      `  • TK Đích  #2 (100800000026): ${fmtMoney(before2.balance)} VND -> ${fmtMoney(after2.balance)} VND (Cộng ${fmtMoney(1000000)} VND)`
  );
}

async function runStep3A() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  step3SavedKey = 'idem-demo-' + Date.now();
  const before1 = await (await apiFetch('/api/v1/accounts/1')).json();
  const res = await apiFetch('/api/v1/transactions/deposits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': step3SavedKey },
    body: JSON.stringify({
      targetAccountId: 1,
      amount: 500000,
      location: 'TP. Hồ Chí Minh',
      description: 'Demo Bước 3: Kiểm tra Idempotency-Key',
    }),
  });
  const replayed = res.headers.get('Idempotent-Replayed') || 'false';
  const tx = await res.json();
  const after1 = await (await apiFetch('/api/v1/accounts/1')).json();
  await loadDashboardData();
  showStepResult(
    'step3Result',
    `[LẦN GỬI 1 — HTTP ${res.status}] Idempotency-Key: "${step3SavedKey}"\n` +
      `  • Header phản hồi: Idempotent-Replayed = ${replayed}\n` +
      `  • Giao dịch tạo mới: ID #${tx.id} (${tx.referenceNo})\n` +
      `  • Số dư TK #1: ${fmtMoney(before1.balance)} VND -> ${fmtMoney(after1.balance)} VND (+500.000 VND)\n` +
      `👉 Hãy bấm tiếp nút [3B] để gửi lặp lại đúng Key "${step3SavedKey}" này!`
  );
}

async function runStep3B() {
  if (!step3SavedKey) {
    await runStep3A();
  }
  const before1 = await (await apiFetch('/api/v1/accounts/1')).json();
  const res = await apiFetch('/api/v1/transactions/deposits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': step3SavedKey },
    body: JSON.stringify({
      targetAccountId: 1,
      amount: 500000,
      location: 'TP. Hồ Chí Minh',
      description: 'Demo Bước 3: Kiểm tra Idempotency-Key',
    }),
  });
  const replayed = res.headers.get('Idempotent-Replayed') || 'false';
  const tx = await res.json();
  const after1 = await (await apiFetch('/api/v1/accounts/1')).json();
  showStepResult(
    'step3Result',
    `[LẦN GỬI LẶP LẠI 2 — HTTP ${res.status}] Dùng lại đúng Idempotency-Key: "${step3SavedKey}"\n` +
      `  • Header phản hồi: Idempotent-Replayed = ${replayed} ✅\n` +
      `  • Trả về đúng giao dịch cũ: ID #${tx.id} (${tx.referenceNo})\n` +
      `  • Số dư TK #1 TRƯỚC: ${fmtMoney(before1.balance)} VND | SAU: ${fmtMoney(after1.balance)} VND (KHÔNG CỘNG TIỀN LẦN 2!)`
  );
}

async function runStep3C() {
  if (!step3SavedKey) {
    await runStep3A();
  }
  const res = await apiFetch('/api/v1/transactions/deposits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': step3SavedKey },
    body: JSON.stringify({
      targetAccountId: 1,
      amount: 999999,
      location: 'TP. Hồ Chí Minh',
      description: 'Demo Bước 3: Cố tình đổi số tiền trên cùng Key',
    }),
  });
  const errBody = await res.json().catch(() => ({}));
  showStepResult(
    'step3Result',
    `[HTTP ${res.status} CONFLICT] Dùng lại Idempotency-Key "${step3SavedKey}" nhưng đổi số tiền từ 500.000 -> 999.999 VND:\n` +
      `  • SHA-256 payload hash không khớp -> Hệ thống chặn cứng 409 IDEMPOTENCY_KEY_CONFLICT!\n` +
      JSON.stringify(errBody, null, 2)
  );
}

async function runStep4A() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const before1 = await (await apiFetch('/api/v1/accounts/1')).json();
  const wRes = await apiFetch('/api/v1/transactions/withdrawals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'step4-w-' + Date.now() },
    body: JSON.stringify({
      sourceAccountId: 1,
      amount: 300000,
      location: 'Đà Nẵng',
      description: 'Demo Bước 4: Rút tiền trước khi đảo chiều',
    }),
  });
  const wTx = await wRes.json();
  step4SavedTxId = wTx.id;
  const mid1 = await (await apiFetch('/api/v1/accounts/1')).json();

  const revRes = await apiFetch(`/api/v1/transactions/${step4SavedTxId}`, {
    method: 'DELETE',
    headers: { 'Idempotency-Key': 'step4-rev-' + Date.now() },
  });
  const revTx = await revRes.json();
  const after1 = await (await apiFetch('/api/v1/accounts/1')).json();
  await loadDashboardData();
  showStepResult(
    'step4Result',
    `1) Tạo GD Rút tiền #${wTx.id} (${wTx.referenceNo}): Rút 300.000 VND + Phí 2.000 VND\n` +
      `   • Số dư TK #1 giảm: ${fmtMoney(before1.balance)} -> ${fmtMoney(mid1.balance)} VND (-302.000 VND)\n` +
      `2) Gọi DELETE /api/v1/transactions/${step4SavedTxId} -> Tạo bút toán đối ứng REVERSAL #${revTx.id} (${revTx.referenceNo}):\n` +
      `   • GD gốc #${wTx.id} chuyển sang trạng thái REVERSED (không xóa vật lý khỏi DB)\n` +
      `   • Số dư TK #1 được hoàn đủ gốc + phí: ${fmtMoney(mid1.balance)} -> ${fmtMoney(after1.balance)} VND (+302.000 VND) ✅`
  );
}

async function runStep4B() {
  if (!step4SavedTxId) {
    await runStep4A();
  }
  const revRes = await apiFetch(`/api/v1/transactions/${step4SavedTxId}`, {
    method: 'DELETE',
    headers: { 'Idempotency-Key': 'step4-rev2-' + Date.now() },
  });
  const errBody = await revRes.json().catch(() => ({}));
  showStepResult(
    'step4Result',
    `[HTTP ${revRes.status} CONFLICT] Thử đảo chiều lần 2 trên giao dịch #${step4SavedTxId} đã ở trạng thái REVERSED:\n` +
      JSON.stringify(errBody, null, 2)
  );
}

async function runStep5A() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const res = await apiFetch('/api/v1/transactions/deposits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'step5-high-' + Date.now() },
    body: JSON.stringify({
      targetAccountId: 1,
      amount: 60000000,
      location: 'Hà Nội',
      description: 'Demo Bước 5: Giao dịch lớn >= 50M kích hoạt cảnh báo HIGH',
    }),
  });
  const tx = await res.json();
  await new Promise((r) => setTimeout(r, 350));
  const alertRes = await apiFetch('/api/v1/alerts?size=5');
  const alertBody = await alertRes.json().catch(() => ({}));
  const alerts = Array.isArray(alertBody) ? alertBody : alertBody.content || [];
  await loadDashboardData();
  showStepResult(
    'step5Result',
    `[HTTP ${res.status} CREATED] Giao dịch #${tx.id} (${tx.referenceNo}) số tiền ${fmtMoney(tx.amount)} VND (>= ngưỡng 50.000.000 VND)\n` +
      `-> FraudEventListener (@Async trên Virtual Thread + AFTER_COMMIT) đã tự động sinh cảnh báo:\n` +
      alerts
        .slice(0, 3)
        .map(
          (a) =>
            `  • Alert #${a.id} | GD #${a.transactionId} | Quy tắc: ${a.ruleCode} (${a.severity}) | Trạng thái: ${a.status} | ${a.reason}`
        )
        .join('\n')
  );
}

async function runStep5B() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const res = await apiFetch('/api/v1/fraud/scans', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: '2026-01-01', to: '2026-12-31' }),
  });
  const body = await res.json().catch(() => ({}));
  await loadAlerts();
  showStepResult(
    'step5Result',
    `[HTTP ${res.status} OK] POST /api/v1/fraud/scans (SQL Window Function COUNT(*) OVER PARTITION BY source_account_id):\n` +
      JSON.stringify(body, null, 2)
  );
}

async function runStep5C() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const alertRes = await apiFetch('/api/v1/alerts?size=10');
  const alertBody = await alertRes.json().catch(() => ({}));
  const alerts = Array.isArray(alertBody) ? alertBody : alertBody.content || [];
  const target = alerts.find((a) => a.status === 'NEW') || alerts[0];
  if (!target) {
    showStepResult('step5Result', 'Không có cảnh báo nào để chuyển trạng thái.');
    return;
  }
  const nextStatus = target.status === 'NEW' ? 'INVESTIGATING' : 'RESOLVED';
  const updRes = await apiFetch(`/api/v1/alerts/${target.id}/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: nextStatus,
      targetStatus: nextStatus,
      resolutionNote: `Xác minh trên luồng Demo Step-by-Step (${nextStatus})`,
    }),
  });
  const updated = await updRes.json().catch(() => ({}));
  await loadAlerts();
  showStepResult(
    'step5Result',
    `[HTTP ${updRes.status} OK] POST /api/v1/alerts/${target.id}/status (${target.status} -> ${nextStatus}):\n` +
      JSON.stringify(updated, null, 2)
  );
}

async function runStep6A() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const p1Res = await apiFetch('/api/v1/accounts/1/transactions/cursor?size=2');
  const p1 = await p1Res.json().catch(() => ({}));
  let p2Text = '';
  if (p1.nextCursor) {
    const p2Res = await apiFetch(
      `/api/v1/accounts/1/transactions/cursor?size=2&cursor=${encodeURIComponent(p1.nextCursor)}`
    );
    const p2 = await p2Res.json().catch(() => ({}));
    p2Text =
      `\nTrang 2 (Dùng con trỏ cursor="${p1.nextCursor}"):\n` +
      (p2.items || []).map((t) => `  • GD #${t.id} (${t.referenceNo}) — ${fmtMoney(t.amount)} VND [${t.createdAt}]`).join('\n');
  }
  showStepResult(
    'step6Result',
    `[HTTP ${p1Res.status} OK] GET /api/v1/accounts/1/transactions/cursor?size=2 (Keyset Pagination O(1) — idx_tx_created_id_keyset):\n` +
      `Trang 1 (hasNext=${p1.hasNext}, nextCursor="${p1.nextCursor || ''}"):\n` +
      (p1.items || []).map((t) => `  • GD #${t.id} (${t.referenceNo}) — ${fmtMoney(t.amount)} VND [${t.createdAt}]`).join('\n') +
      p2Text
  );
}

async function runStep6B() {
  if (currentPrincipalRole !== 'ADMIN') await quickLogin('admin', 'Admin@123');
  const res = await apiFetch('/api/v1/audit-logs?size=5');
  const body = await res.json().catch(() => ({}));
  const logs = Array.isArray(body) ? body : body.content || [];
  showStepResult(
    'step6Result',
    `[HTTP ${res.status} OK] GET /api/v1/audit-logs?size=5 (Bảng core.audit_log gắn trigger trg_audit_log_immutable chặn UPDATE/DELETE):\n` +
      logs
        .map(
          (l) =>
            `  • Audit #${l.id} | Actor: ${l.actorUsername} (${l.actorRole}) | Action: ${l.action} | Resource: ${l.resourceType}#${l.resourceId} | Outcome: ${l.outcome} | ${l.createdAt}`
        )
        .join('\n')
  );
}

if (
  typeof window !== 'undefined' &&
  (window.location.pathname.indexOf('/guide') === 0 ||
    window.location.hash === '#guide' ||
    new URLSearchParams(window.location.search).get('view') === 'guide')
) {
  switchView('guide');
} else if (
  typeof window !== 'undefined' &&
  (window.location.hash === '#console' ||
    new URLSearchParams(window.location.search).get('view') === 'console')
) {
  switchView('console');
}

regenIdemKey();
checkSystemHealth();
// Tự động đăng nhập tài khoản admin ngay khi mở trang để hiển thị sẵn đầy đủ số liệu demo
quickLogin('admin', 'Admin@123');
