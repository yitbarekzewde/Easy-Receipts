const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const read = file => readFileSync(path.join(root, file), "utf8");

test("both dashboard entry points load the cloud dashboard and required UI", () => {
    const rootHtml = read("dashboard.html");
    const hostedHtml = read("public/dashboard.html");

    assert.match(rootHtml, /src="public\/dashboard\.js"/);
    assert.match(hostedHtml, /src="dashboard\.js"/);
    for (const html of [rootHtml, hostedHtml]) {
        for (const id of [
            "dashboardStatus",
            "adminLoginForm",
            "googleSignIn",
            "dashboardOtpGate",
            "dashboardOtpForm",
            "dashboardContent",
            "usersTableBody",
            "userModal"
        ]) {
            assert.match(html, new RegExp(`id="${id}"`));
        }
        assert.match(html, /device-only mode are not uploaded/);
    }
});

test("dashboard access is gated by the verified Firebase admin claim", () => {
    const client = read("public/dashboard.js");
    const functions = read("functions/index.js");

    assert.match(client, /getIdTokenResult\(true\)/);
    assert.match(client, /token\.claims\.admin !== true/);
    assert.match(client, /const sendDashboardOtp = httpsCallable\(functions, "sendDashboardOtp"\)/);
    assert.match(client, /const verifyDashboardOtp = httpsCallable\(functions, "verifyDashboardOtp"\)/);
    assert.match(client, /const listBusinessAccounts = httpsCallable\(functions, "listBusinessAccounts"\)/);
    assert.match(client, /const getAccountBusinessData = httpsCallable\(functions, "getAccountBusinessData"\)/);
    assert.match(functions, /request\.auth\.token\.admin !== true/);
    assert.match(functions, /async function requireDashboardOtp\(request\)/);
    assert.equal((functions.match(/await requireDashboardOtp\(request\)/g) || []).length, 2);
    assert.match(functions, /!Number\.isFinite\(authorization\.expiresAt\)/);
    assert.match(functions, /authorization\.expiresAt <= Date\.now\(\)/);
    assert.match(functions, /authTime: request\.auth\.token\.auth_time/);
    assert.match(client, /scheduleDashboardOtpExpiry\(response\.data\.expiresAt\)/);
});

test("dashboard email OTP is fixed to the owner inbox and expires on the server", () => {
    const functions = read("functions/index.js");
    const appsScript = read("google-apps-script/Code.gs");

    assert.match(functions, /const DASHBOARD_OTP_EMAIL = "yitbarek\.etc@gmail\.com"/);
    assert.match(functions, /DASHBOARD_OTP_WINDOW_MS = 15 \* 60 \* 1000/);
    assert.match(appsScript, /CONTACT_EMAIL: 'yitbarek\.etc@gmail\.com'/);
    assert.match(appsScript, /case 'sendDashboardOTP':/);
    assert.match(appsScript, /case 'verifyDashboardOTP':/);
    assert.match(appsScript, /sendOtp_\(EASY_RECEIPT_BACKEND_CONFIG\.CONTACT_EMAIL, 'dashboard'\)/);
    assert.match(appsScript, /withValidOtp_\('dashboard', email, otpValue/);
});

test("dashboard business data is sourced from cloud callables, not browser storage", () => {
    const client = read("public/dashboard.js");

    assert.doesNotMatch(client, /localStorage|sessionStorage/);
    assert.match(client, /Only data synced to this account/);
    assert.match(client, /getAccountBusinessData\(\{ uid: account\.uid \}\)/);
});
