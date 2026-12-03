import { getApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import {
    GoogleAuthProvider,
    onAuthStateChanged,
    signInWithEmailAndPassword,
    signInWithPopup,
    signOut
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";
import { getFunctions, httpsCallable } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-functions.js";
import { auth } from "./firebase-config.js";

const functions = getFunctions(getApp(), "africa-south1");
const sendDashboardOtp = httpsCallable(functions, "sendDashboardOtp");
const verifyDashboardOtp = httpsCallable(functions, "verifyDashboardOtp");
const listBusinessAccounts = httpsCallable(functions, "listBusinessAccounts");
const getAccountBusinessData = httpsCallable(functions, "getAccountBusinessData");
const element = id => document.getElementById(id);
let accounts = [];
let isAdmin = false;
let isDashboardOtpVerified = false;
let authRun = 0;
let dashboardOtpExpiryTimer = null;

function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, character => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[character]);
}

function scheduleDashboardOtpExpiry(expiresAt) {
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        throw new Error("The confirmation service returned an invalid expiration time.");
    }
    if (dashboardOtpExpiryTimer) clearTimeout(dashboardOtpExpiryTimer);
    dashboardOtpExpiryTimer = setTimeout(requireDashboardOtpAgain, expiresAt - Date.now());
}

function formatDate(value) {
    if (!value) return "—";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime())
        ? "—"
        : parsed.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function formatMoney(value) {
    return `R ${(Number(value) || 0).toFixed(2)}`;
}

function setStatus(message, state = "") {
    const status = element("dashboardStatus");
    status.textContent = message;
    status.dataset.state = state;
}

function setOtpStatus(message, state = "") {
    const status = element("dashboardOtpStatus");
    status.textContent = message;
    status.dataset.state = state;
}

function isDashboardOtpRequired(error) {
    return error && (
        error.details && error.details.reason === "dashboard-otp-required"
        || error.code === "functions/failed-precondition"
            && error.message === "Confirm the dashboard email code before accessing account data."
    );
}

function clearDashboardData() {
    accounts = [];
    element("usersTableBody").innerHTML = "";
    element("statsRow").innerHTML = "";
    element("syncMessage").textContent = "";
    element("modalProfileInfo").innerHTML = "";
    element("modalBusinessData").innerHTML = "";
}

function requireDashboardOtpAgain() {
    isDashboardOtpVerified = false;
    if (dashboardOtpExpiryTimer) {
        clearTimeout(dashboardOtpExpiryTimer);
        dashboardOtpExpiryTimer = null;
    }
    closeAccountModal();
    clearDashboardData();
    element("dashboardContent").hidden = true;
    element("dashboardOtpGate").hidden = false;
    element("dashboardOtpForm").hidden = true;
    element("dashboardOtp").value = "";
    setOtpStatus("Your confirmation expired. Request a new email code to continue.", "error");
    setStatus("Dashboard email confirmation is required.", "error");
}

function describeError(error) {
    const code = error && error.code || "";
    if (code === "functions/permission-denied") {
        return "This account does not have the administrator claim required to view cross-account data.";
    }
    if (code === "functions/not-found") {
        return "The dashboard service is not deployed or enabled for this project yet.";
    }
    if (code === "functions/failed-precondition") {
        return error.message || "Cloud business data is incomplete or invalid.";
    }
    return error && error.message
        ? `Request failed: ${error.message}`
        : "The request failed. Please try again.";
}

function renderStats() {
    const active = accounts.filter(account => !account.disabled).length;
    const disabled = accounts.length - active;
    element("statsRow").innerHTML = [
        ["fa-users", accounts.length, "Firebase accounts"],
        ["fa-user-check", active, "Active accounts"],
        ["fa-user-slash", disabled, "Disabled accounts"]
    ].map(([icon, value, label]) =>
        `<div class="stat-card"><div class="num"><i class="fas ${icon}" aria-hidden="true"></i> ${value}</div><div class="label">${label}</div></div>`
    ).join("");
}

function renderUsers() {
    const search = element("searchInput").value.trim().toLowerCase();
    const sort = element("sortSelect").value;
    const rows = accounts.filter(account =>
        [account.displayName, account.email].some(value => String(value || "").toLowerCase().includes(search))
    );
    const time = value => {
        const parsed = Date.parse(value || "");
        return Number.isFinite(parsed) ? parsed : 0;
    };

    if (sort === "newest") rows.sort((a, b) => time(b.createdAt) - time(a.createdAt));
    else if (sort === "oldest") rows.sort((a, b) => time(a.createdAt) - time(b.createdAt));
    else if (sort === "az") rows.sort((a, b) =>
        String(a.displayName || a.email || "").localeCompare(String(b.displayName || b.email || ""))
    );
    else rows.sort((a, b) => time(b.lastSignInAt) - time(a.lastSignInAt));

    const tbody = element("usersTableBody");
    const empty = element("usersEmptyState");
    tbody.innerHTML = rows.map(account => `
        <tr>
            <td data-label="Account"><b>${escapeHtml(account.displayName || "Unnamed account")}</b></td>
            <td data-label="Email">${escapeHtml(account.email || "—")}</td>
            <td data-label="Registered">${escapeHtml(formatDate(account.createdAt))}</td>
            <td data-label="Last sign-in">${escapeHtml(formatDate(account.lastSignInAt))}</td>
            <td data-label="Status"><span class="badge ${account.disabled ? "fail" : "login"}">${account.disabled ? "Disabled" : "Active"}</span></td>
            <td data-label="Business data"><button type="button" class="button" data-account-uid="${escapeHtml(account.uid)}">View data</button></td>
        </tr>`
    ).join("");
    empty.style.display = rows.length ? "none" : "block";
    empty.textContent = accounts.length ? "No accounts match your search." : "No Firebase accounts were returned.";
    tbody.querySelectorAll("[data-account-uid]").forEach(button => {
        button.addEventListener("click", () => openAccountData(button.dataset.accountUid));
    });
}

async function loadAccounts() {
    if (!isAdmin || !isDashboardOtpVerified) return;
    const run = authRun;
    const button = element("refreshAccounts");
    button.disabled = true;
    element("syncMessage").textContent = "Loading account pages from Firebase Authentication...";
    try {
        const loaded = [];
        const seenTokens = new Set();
        let pageToken = null;
        do {
            const request = { pageSize: 100 };
            if (pageToken) request.pageToken = pageToken;
            const response = await listBusinessAccounts(request);
            if (!isAdmin || !isDashboardOtpVerified || run !== authRun) return;
            if (!response.data || !Array.isArray(response.data.accounts)) {
                throw new Error("The dashboard service returned an invalid account list.");
            }
            loaded.push(...response.data.accounts);
            pageToken = response.data.nextPageToken || null;
            if (pageToken && seenTokens.has(pageToken)) {
                throw new Error("Firebase returned a repeated account page token.");
            }
            if (pageToken) seenTokens.add(pageToken);
        } while (pageToken);

        accounts = loaded;
        renderStats();
        renderUsers();
        element("syncMessage").textContent = `${accounts.length} Firebase account${accounts.length === 1 ? "" : "s"} loaded. Open an account to load its cloud-synced customers and receipts.`;
        setStatus(`Connected as ${auth.currentUser.email || "administrator"}.`, "success");
    } catch (error) {
        if (!isAdmin || run !== authRun) return;
        if (isDashboardOtpRequired(error)) {
            requireDashboardOtpAgain();
            return;
        }
        console.error("Could not load Firebase business accounts.", error);
        element("syncMessage").textContent = describeError(error);
        setStatus("The account list could not be loaded.", "error");
    } finally {
        button.disabled = false;
    }
}

function renderAccountData(result) {
    const customers = Array.isArray(result.customers) ? result.customers : [];
    const receipts = Array.isArray(result.receipts) ? result.receipts : [];
    const customerRows = customers.map(customer => `
        <tr>
            <td>${escapeHtml(customer.name || "Unnamed customer")}</td>
            <td>${escapeHtml(customer.email || "—")}</td>
            <td>${escapeHtml(customer.phone || "—")}</td>
            <td>${formatMoney(customer.due)}</td>
            <td>${formatMoney(customer.deposit)}</td>
        </tr>`
    ).join("");
    const receiptRows = receipts.map(receipt => {
        const receiptItems = Array.isArray(receipt.items) ? receipt.items : [];
        const itemList = receiptItems.length
            ? `<ul class="receipt-items">${receiptItems.map(item =>
                `<li>${escapeHtml(item.name || "Item")} × ${Number(item.qty) || 0}</li>`
            ).join("")}</ul>`
            : "—";
        return `<tr>
            <td>${escapeHtml(receipt.receiptRef || receipt.id || "Receipt")}</td>
            <td>${escapeHtml(receipt.customer || "—")}<br><span class="muted">${escapeHtml(receipt.store || "")}</span></td>
            <td>${escapeHtml(formatDate(receipt.createdAt || receipt.timestamp))}</td>
            <td>${itemList}</td>
            <td>${formatMoney(receipt.total)}</td>
            <td>${formatMoney(receipt.paid)}</td>
        </tr>`;
    }).join("");

    element("modalBusinessData").innerHTML = `
        <p class="local-data-note">Only data synced to this account’s Firestore storage is available. If no records appear, the account may have no saved records or may be using device-only storage.</p>
        <section class="business-data-section">
            <h4>Customers (${customers.length})</h4>
            ${customers.length ? `<div class="business-data-table-wrap"><table class="business-data-table"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Due</th><th>Deposit</th></tr></thead><tbody>${customerRows}</tbody></table></div>` : '<p class="empty-state">No customer records found in cloud storage.</p>'}
        </section>
        <section class="business-data-section">
            <h4>Receipts (${receipts.length})</h4>
            ${receipts.length ? `<div class="business-data-table-wrap"><table class="business-data-table"><thead><tr><th>Reference</th><th>Customer / store</th><th>Date</th><th>Items</th><th>Total</th><th>Paid</th></tr></thead><tbody>${receiptRows}</tbody></table></div>` : '<p class="empty-state">No receipt records found in cloud storage.</p>'}
        </section>`;
}

async function openAccountData(uid) {
    if (!isAdmin || !isDashboardOtpVerified) return;
    const run = authRun;
    const account = accounts.find(item => item.uid === uid);
    if (!account) return;
    const modal = element("userModal");
    modal.classList.add("show");
    modal.setAttribute("aria-hidden", "false");
    element("modalUserTitle").textContent = `${account.displayName || account.email || "Account"} data`;
    element("modalProfileInfo").innerHTML = `
        <div class="profile-line"><b>Email</b><span>${escapeHtml(account.email || "—")}</span></div>
        <div class="profile-line"><b>Registered</b><span>${escapeHtml(formatDate(account.createdAt))}</span></div>
        <div class="profile-line"><b>Last sign-in</b><span>${escapeHtml(formatDate(account.lastSignInAt))}</span></div>`;
    element("modalBusinessData").textContent = "Loading cloud-synced customer and receipt data...";
    element("closeUserModal").focus();
    try {
        const response = await getAccountBusinessData({ uid: account.uid });
        if (!isAdmin || !isDashboardOtpVerified || run !== authRun) return;
        if (!response.data || !Array.isArray(response.data.customers) || !Array.isArray(response.data.receipts)) {
            throw new Error("The dashboard service returned incomplete business data.");
        }
        renderAccountData(response.data);
    } catch (error) {
        if (!isAdmin || run !== authRun) return;
        if (isDashboardOtpRequired(error)) {
            requireDashboardOtpAgain();
            return;
        }
        console.error("Could not load this account's cloud data.", error);
        element("modalBusinessData").innerHTML = `<p class="empty-state">${escapeHtml(describeError(error))}</p>`;
    }
}

function closeAccountModal() {
    const modal = element("userModal");
    modal.classList.remove("show");
    modal.setAttribute("aria-hidden", "true");
}

element("adminLoginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    button.disabled = true;
    setStatus("Signing in...", "");
    try {
        await signInWithEmailAndPassword(auth, element("adminEmail").value.trim(), element("adminPassword").value);
    } catch (error) {
        console.error("Could not sign in to the business dashboard.", error);
        setStatus(`Sign-in failed: ${error.message || "Please check your credentials."}`, "error");
    } finally {
        button.disabled = false;
    }
});

element("googleSignIn").addEventListener("click", async event => {
    event.currentTarget.disabled = true;
    setStatus("Opening Google sign-in...", "");
    try {
        await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (error) {
        if (error.code !== "auth/popup-closed-by-user") {
            console.error("Could not sign in with Google.", error);
            setStatus(`Google sign-in failed: ${error.message || "Please try again."}`, "error");
        }
    } finally {
        event.currentTarget.disabled = false;
    }
});

element("signOut").addEventListener("click", async () => {
    try {
        await signOut(auth);
    } catch (error) {
        console.error("Could not sign out of the business dashboard.", error);
        setStatus(`Sign-out failed: ${error.message || "Please try again."}`, "error");
    }
});

element("sendDashboardOtp").addEventListener("click", async event => {
    const button = event.currentTarget;
    const run = authRun;
    button.disabled = true;
    setOtpStatus("Sending a confirmation code...", "");
    try {
        const response = await sendDashboardOtp();
        if (run !== authRun || !isAdmin) return;
        element("dashboardOtpForm").hidden = false;
        element("dashboardOtp").focus();
        setOtpStatus(`A code was sent to ${response.data.email || "the administrator email"}.`, "success");
    } catch (error) {
        if (run !== authRun) return;
        console.error("Could not send dashboard confirmation code.", error);
        setOtpStatus(error.message || "Could not send the email code. Please try again.", "error");
    } finally {
        button.disabled = false;
    }
});

element("dashboardOtpForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = element("verifyDashboardOtp");
    const run = authRun;
    const otp = element("dashboardOtp").value.trim();
    if (!/^\d{6}$/.test(otp)) {
        setOtpStatus("Enter the six-digit code from your email.", "error");
        return;
    }

    button.disabled = true;
    setOtpStatus("Checking the code...", "");
    try {
        const response = await verifyDashboardOtp({ otp });
        if (run !== authRun || !isAdmin) return;
        if (!response.data || response.data.success !== true) {
            throw new Error("The confirmation service returned an invalid response.");
        }
        scheduleDashboardOtpExpiry(response.data.expiresAt);
        isDashboardOtpVerified = true;
        element("dashboardOtpGate").hidden = true;
        element("dashboardOtp").value = "";
        element("dashboardContent").hidden = false;
        setOtpStatus("Email confirmation complete.", "success");
        setStatus("Dashboard email confirmed.", "success");
        await loadAccounts();
    } catch (error) {
        if (run !== authRun) return;
        console.error("Could not verify dashboard confirmation code.", error);
        setOtpStatus(error.message || "The code could not be verified. Please try again.", "error");
    } finally {
        button.disabled = false;
    }
});

element("refreshAccounts").addEventListener("click", loadAccounts);
element("searchInput").addEventListener("input", renderUsers);
element("sortSelect").addEventListener("change", renderUsers);
element("closeUserModal").addEventListener("click", closeAccountModal);
element("userModal").addEventListener("click", event => {
    if (event.target === element("userModal")) closeAccountModal();
});
document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeAccountModal();
});

onAuthStateChanged(auth, async user => {
    const run = ++authRun;
    isAdmin = false;
    isDashboardOtpVerified = false;
    if (dashboardOtpExpiryTimer) {
        clearTimeout(dashboardOtpExpiryTimer);
        dashboardOtpExpiryTimer = null;
    }
    closeAccountModal();
    element("dashboardContent").hidden = true;
    element("adminLoginForm").hidden = Boolean(user);
    element("googleSignIn").hidden = Boolean(user);
    element("adminSession").hidden = !user;
    element("dashboardOtpGate").hidden = true;
    element("dashboardOtpForm").hidden = true;
    element("dashboardOtp").value = "";
    setOtpStatus("");
    element("signedInAs").textContent = user ? `Signed in as ${user.email || "Firebase user"}` : "";
    clearDashboardData();

    if (!user) {
        setStatus("Sign in with the authorized administrator account to load Firebase accounts.", "");
        return;
    }

    setStatus("Checking administrator access...", "");
    try {
        const token = await user.getIdTokenResult(true);
        if (run !== authRun) return;
        if (token.claims.admin !== true) {
            setStatus("Access denied. This Firebase account does not have the admin: true claim.", "error");
            return;
        }
        isAdmin = true;
        element("dashboardOtpGate").hidden = false;
        setStatus("Administrator access confirmed. Verify your email to continue.", "success");
    } catch (error) {
        if (run !== authRun) return;
        console.error("Could not verify dashboard administrator access.", error);
        setStatus(`Could not verify administrator access: ${error.message || "Please sign in again."}`, "error");
    }
}, error => {
    console.error("Firebase dashboard authentication failed.", error);
    setStatus(`Authentication error: ${error.message || "Please reload the page."}`, "error");
});
