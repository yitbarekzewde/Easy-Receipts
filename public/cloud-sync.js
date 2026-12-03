import {
    GoogleAuthProvider,
    onAuthStateChanged,
    reload,
    sendEmailVerification,
    signInWithCredential,
    signOut
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";
import {
    collection,
    doc,
    getDoc,
    onSnapshot,
    runTransaction,
    setDoc,
    writeBatch
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";
import { auth, db } from "./firebase-config.js";

const BUSINESS_KEYS = new Set([
    "p3_active_cart",
    "p3_auto_prices",
    "p3_box_barcodes",
    "p3_pos_drafts",
    "p3_pos_deleted_drafts",
    "p3_pos_snapshots",
    "p3_receipt_sequences",
    "p3_saved_customers",
    "p3_deleted_customers",
    "p3_saved_stores",
    "p3_stock_audit",
    "p3_stock_items"
]);
const MAX_VALUE_LENGTH = 200000;
const MAX_VALUE_BYTES = 800000;
const MAX_INITIAL_DOCUMENTS = 499;
const MAX_CHUNK_CODE_POINTS = 150000;
const CHUNK_MARKER_PREFIX = "__EASY_RECEIPT_CHUNKS_V1__:";
const SYNC_NOTICE_TIMEOUT = 8000;
let activeUid = "";
let authenticatedUser = null;
let syncReady = false;
let applyingRemoteChanges = false;
let unsubscribeData = null;
let pendingWrites = new Map();
let flushTimer = 0;
let latestRemoteChangeAt = 0;
let syncNoticeTimer = 0;
let signInPromptVisible = false;
window.easyReceiptHasAuthAccount = false;

const CATALOG_KEYS = new Set([
    "p3_auto_prices",
    "p3_box_barcodes",
    "p3_saved_customers",
    "p3_saved_stores",
    "p3_stock_items"
]);
const CATALOG_REFRESH_MS = 60000;
let staffContext = null;
let catalogTimer = 0;
let authRun = 0;

window.easyReceiptSendVerificationEmail = async () => {
    const user = auth.currentUser;
    if (!user || !user.email) throw new Error("Sign in with an email account before verifying your email.");
    await reload(user);
    if (user.emailVerified) {
        window.authManager?.setEmailVerificationState(true);
        return false;
    }
    await sendEmailVerification(user, {
        url: new URL("email-verification.html?verified=1", import.meta.url).toString()
    });
    return true;
};

function getStorageMode() {
    try {
        const settings = JSON.parse(localStorage.getItem("p3_app_settings") || "{}");
        return settings.storageMode === "local" ? "local" : "cloud";
    } catch (error) {
        console.error("Could not read the business data storage preference.", error);
        return "cloud";
    }
}

function hasVerifiedSavedEmail() {
    try {
        const profile = JSON.parse(localStorage.getItem("p3_user_profile") || "null");
        return Boolean(profile?.email && profile.emailVerified === true);
    } catch (error) {
        console.error("Could not check the saved email verification state.", error);
        return false;
    }
}

function hideVerifiedSignInPrompt() {
    if (signInPromptVisible && hasVerifiedSavedEmail()) hideSyncNotice();
}

window.easyReceiptRefreshSignInPrompt = hideVerifiedSignInPrompt;

function isBusinessKey(key) {
    return BUSINESS_KEYS.has(key) && !(staffContext && CATALOG_KEYS.has(key));
}

async function fetchOwnerValue(ownerUid, key) {
    const snapshot = await getDoc(doc(db, "users", ownerUid, "appData", key));
    if (!snapshot.exists()) return null;
    const stored = snapshot.data().value;
    const count = getChunkCount(stored);
    if (!count) return stored;
    const parts = await Promise.all(Array.from({ length: count }, (_, index) =>
        getDoc(doc(db, "users", ownerUid, "appData", chunkKey(key, index)))));
    if (parts.some(part => !part.exists())) return undefined;
    return parts.map(part => part.data().value).join("");
}

async function refreshOwnerCatalog(ownerUid) {
    let changed = 0;
    for (const key of CATALOG_KEYS) {
        const value = await fetchOwnerValue(ownerUid, key);
        if (value === undefined) continue;
        applyingRemoteChanges = true;
        try {
            if (value === null) {
                if (localStorage.getItem(key) !== null) {
                    localStorage.removeItem(key);
                    changed += 1;
                }
            } else if (localStorage.getItem(key) !== value) {
                localStorage.setItem(key, value);
                changed += 1;
            }
        } finally {
            applyingRemoteChanges = false;
        }
    }
    return changed;
}

function startCatalogRefresh(ownerUid) {
    window.clearInterval(catalogTimer);
    catalogTimer = window.setInterval(() => {
        refreshOwnerCatalog(ownerUid).then(changed => {
            if (changed) showSyncNotice("The business owner updated products or prices. Reload to refresh this page.", false, true);
        }).catch(error => console.warn("Could not refresh the owner catalog.", error));
    }, CATALOG_REFRESH_MS);
}

async function loadStaffRecord(user) {
    try {
        const snapshot = await getDoc(doc(db, "staff", user.uid));
        return snapshot.exists() ? snapshot.data() : null;
    } catch (error) {
        console.warn("Could not check the cashier record.", error);
        return null;
    }
}

function resetDeviceIfAccountChanged(uid) {
    const previous = localStorage.getItem("p3_device_owner");
    if (previous && previous !== uid) {
        BUSINESS_KEYS.forEach(key => localStorage.removeItem(key));
        localStorage.removeItem("p3_active_customer");
        localStorage.removeItem("p3_active_store");
    }
    if (previous !== uid) localStorage.setItem("p3_device_owner", uid);
}

function getChunkCount(value) {
    const match = typeof value === "string" && value.match(/^__EASY_RECEIPT_CHUNKS_V1__:(\d+)$/);
    return match ? Number(match[1]) : 0;
}

function chunkKey(key, index) {
    return `${key}__chunk_${index}`;
}

function encodeCloudEntry(key, value) {
    if (value.length <= MAX_VALUE_LENGTH && new TextEncoder().encode(value).length <= MAX_VALUE_BYTES) {
        return [[key, value]];
    }
    const chunks = value.match(new RegExp(`[\\s\\S]{1,${MAX_CHUNK_CODE_POINTS}}`, "gu")) || [];
    if (chunks.length > 9) throw new Error("A business data record is too large to sync safely.");
    return [
        [key, `${CHUNK_MARKER_PREFIX}${chunks.length}`],
        ...chunks.map((chunk, index) => [chunkKey(key, index), chunk])
    ];
}

async function writeCloudValue(uid, key, value) {
    const baseReference = doc(db, "users", uid, "appData", key);
    const previousSnapshot = await getDoc(baseReference);
    const previousChunkCount = getChunkCount(previousSnapshot.data()?.value);
    const batch = writeBatch(db);
    let nextChunkCount = 0;

    if (value === null) {
        batch.delete(baseReference);
    } else {
        const entries = encodeCloudEntry(key, value);
        if (entries.length > 10) throw new Error(`The local record ${key} is too large to sync safely.`);
        entries.forEach(([entryKey, entryValue]) => {
            batch.set(doc(db, "users", uid, "appData", entryKey), { value: entryValue });
        });
        nextChunkCount = getChunkCount(entries[0][1]);
    }

    for (let index = nextChunkCount; index < previousChunkCount; index += 1) {
        batch.delete(doc(db, "users", uid, "appData", chunkKey(key, index)));
    }
    await batch.commit();
}

function getOrCreateSyncNotice() {
    let notice = document.getElementById("cloudSyncNotice");
    if (!notice) {
        notice = document.createElement("div");
        notice.id = "cloudSyncNotice";
        notice.setAttribute("role", "status");
        notice.setAttribute("aria-live", "polite");
        document.body.appendChild(notice);
    }
    notice.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:20000;width:min(340px,calc(100vw - 32px));padding:12px 14px;border-radius:8px;background:#172722;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.22);font:600 13px/1.45 Arial,sans-serif;box-sizing:border-box";
    return notice;
}

function hideSyncNotice() {
    window.clearTimeout(syncNoticeTimer);
    syncNoticeTimer = 0;
    signInPromptVisible = false;
    const notice = document.getElementById("cloudSyncNotice");
    if (notice) notice.style.display = "none";
}

function createSyncNoticeCloseButton() {
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.textContent = "\u00d7";
    closeButton.title = "Dismiss";
    closeButton.setAttribute("aria-label", "Dismiss");
    closeButton.style.cssText = "flex:0 0 auto;width:auto;border:0;background:transparent;color:#fff;font-size:18px;line-height:1;cursor:pointer;padding:2px 4px;margin:-2px -4px 0 0";
    closeButton.addEventListener("click", hideSyncNotice);
    return closeButton;
}

function renderGoogleSignInButton(container) {
    const tryRender = () => {
        if (!window.google?.accounts?.id?.renderButton) return false;
        try {
            window.google.accounts.id.renderButton(container, { type: "standard", theme: "outline", size: "medium", text: "signin_with" });
        } catch (error) {
            console.error("Could not render the Google sign-in button.", error);
        }
        return true;
    };
    if (tryRender()) return;
    let attempts = 0;
    const retryTimer = window.setInterval(() => {
        attempts += 1;
        if (tryRender() || attempts >= 20) window.clearInterval(retryTimer);
    }, 250);
}

function showSignInPrompt(message) {
    hideSyncNotice();
    const notice = getOrCreateSyncNotice();
    notice.replaceChildren();
    notice.style.display = "block";
    notice.style.background = "#172722";

    const header = document.createElement("div");
    header.style.cssText = "display:flex;align-items:flex-start;gap:10px";

    const text = document.createElement("div");
    text.textContent = message;
    text.style.cssText = "flex:1;margin-bottom:10px";
    header.appendChild(text);
    header.appendChild(createSyncNoticeCloseButton());
    notice.appendChild(header);

    const googleButtonHost = document.createElement("div");
    notice.appendChild(googleButtonHost);
    renderGoogleSignInButton(googleButtonHost);
    signInPromptVisible = true;
}

function showSyncNotice(message, isError = false, offerReload = false) {
    hideSyncNotice();
    const notice = getOrCreateSyncNotice();
    notice.replaceChildren();
    notice.style.display = "flex";
    notice.style.alignItems = "center";
    notice.style.gap = "10px";
    notice.style.background = isError ? "#9b2c2c" : "#172722";

    const text = document.createElement("div");
    text.textContent = message;
    text.style.flex = "1";
    notice.appendChild(text);

    if (offerReload) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "Reload";
        button.style.cssText = "flex:0 0 auto;width:auto;margin:0;padding:5px 9px;border:0;border-radius:4px;background:#fff;color:#172722;font-weight:700;cursor:pointer";
        button.addEventListener("click", () => window.location.reload());
        notice.appendChild(button);
    }

    notice.appendChild(createSyncNoticeCloseButton());
    syncNoticeTimer = window.setTimeout(hideSyncNotice, SYNC_NOTICE_TIMEOUT);
}

function readLocalBusinessData() {
    const entries = [];
    for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!isBusinessKey(key)) continue;
        const value = localStorage.getItem(key);
        if (value !== null) entries.push([key, value]);
    }
    return entries;
}

function readPendingState(uid) {
    try {
        const stored = JSON.parse(localStorage.getItem(`easyReceiptPending:${uid}`) || '{"keys":[],"deleted":[]}');
        return {
            keys: new Set(Array.isArray(stored.keys) ? stored.keys.filter(isBusinessKey) : []),
            deleted: new Set(Array.isArray(stored.deleted) ? stored.deleted.filter(isBusinessKey) : [])
        };
    } catch (error) {
        console.error("Could not read pending cloud changes.", error);
        return { keys: new Set(), deleted: new Set() };
    }
}

function savePendingState(uid, state) {
    const storageKey = `easyReceiptPending:${uid}`;
    try {
        if (!state.keys.size) {
            localStorage.removeItem(storageKey);
            return;
        }
        localStorage.setItem(storageKey, JSON.stringify({
            keys: [...state.keys],
            deleted: [...state.deleted]
        }));
    } catch (error) {
        console.error("Could not preserve the cloud sync retry marker.", error);
        showSyncNotice("Could not save the sync retry marker on this device. Keep this page open until the connection is restored.", true);
    }
}

function markPending(uid, key, deleted) {
    const state = readPendingState(uid);
    state.keys.add(key);
    if (deleted) state.deleted.add(key);
    else state.deleted.delete(key);
    savePendingState(uid, state);
}

function clearSyncedPending(uid, batch) {
    const state = readPendingState(uid);
    for (const key of batch.keys()) {
        if (pendingWrites.has(key)) continue;
        state.keys.delete(key);
        state.deleted.delete(key);
    }
    savePendingState(uid, state);
}

function queueWrite(key, value) {
    if (!activeUid || !isBusinessKey(key)) return;
    pendingWrites.set(key, value);
    markPending(activeUid, key, value === null);
    if (!syncReady) return;
    window.clearTimeout(flushTimer);
    flushTimer = window.setTimeout(() => void flushWrites(), 250);
}

async function flushWrites() {
    if (!syncReady || !activeUid || pendingWrites.size === 0) return;
    const uid = activeUid;
    const batch = pendingWrites;
    pendingWrites = new Map();
    const writes = [];

    for (const [key, value] of batch) {
        writes.push(writeCloudValue(uid, key, value));
    }

    try {
        await Promise.all(writes);
        clearSyncedPending(uid, batch);
        if (pendingWrites.size) {
            window.clearTimeout(flushTimer);
            flushTimer = window.setTimeout(() => void flushWrites(), 250);
        }
    } catch (error) {
        console.error("Could not sync Easy Receipt business data.", error);
        for (const [key, value] of batch) {
            if (!pendingWrites.has(key)) pendingWrites.set(key, value);
        }
        showSyncNotice(`Cloud sync failed: ${error.message} Your local changes are saved on this device and will retry.`, true);
        window.clearTimeout(flushTimer);
        flushTimer = window.setTimeout(() => void flushWrites(), 10000);
    }
}

function installStorageSync() {
    const originalSetItem = Storage.prototype.setItem;
    const originalRemoveItem = Storage.prototype.removeItem;

    Storage.prototype.setItem = function (key, value) {
        originalSetItem.call(this, key, value);
        if (this === window.localStorage && !applyingRemoteChanges) queueWrite(String(key), String(value));
    };
    Storage.prototype.removeItem = function (key) {
        originalRemoveItem.call(this, key);
        if (this === window.localStorage && !applyingRemoteChanges) queueWrite(String(key), null);
    };

    window.addEventListener("storage", event => {
        if (event.storageArea === window.localStorage && event.key && isBusinessKey(event.key)) {
            queueWrite(event.key, event.newValue);
        }
    });
}

async function claimInitialSync(uid) {
    const entries = staffContext ? [] : readLocalBusinessData();
    const stateReference = doc(db, "users", uid, "syncMeta", "state");
    const existingState = await getDoc(stateReference);
    if (!existingState.exists()) {
        if (entries.length > 0 && !window.confirm(
            "This account has no cloud data yet. Upload this device's existing Easy Receipt business data to the account so it can be used on your other devices?"
        )) {
            return null;
        }
    }
    const encodedEntries = existingState.exists()
        ? []
        : entries.flatMap(([key, value]) => encodeCloudEntry(key, value));
    if (encodedEntries.length + 1 > MAX_INITIAL_DOCUMENTS) {
        throw new Error("This device has too much local business data to initialize safely in a single sync.");
    }

    const alreadyInitialized = await runTransaction(db, async transaction => {
        const state = await transaction.get(stateReference);
        if (state.exists()) return true;

        for (const [key, value] of encodedEntries) {
            transaction.set(doc(db, "users", uid, "appData", key), { value });
        }
        transaction.set(stateReference, { initialized: true });
        return false;
    });
    return alreadyInitialized;
}

function applySnapshot(snapshot, firstSnapshot) {
    const remoteKeys = new Set();
    const chunkGroups = new Map();
    const documents = [];
    const pendingState = readPendingState(activeUid);
    let changedCount = 0;
    applyingRemoteChanges = true;
    try {
        snapshot.forEach(item => {
            documents.push([item.id, item.data().value]);
        });
        documents.forEach(([key, value]) => {
            const chunkMatch = key.match(/^(p3_[A-Za-z0-9_]+)__chunk_(\d+)$/);
            if (chunkMatch && BUSINESS_KEYS.has(chunkMatch[1])) {
                const group = chunkGroups.get(chunkMatch[1]) || new Map();
                group.set(Number(chunkMatch[2]), value);
                chunkGroups.set(chunkMatch[1], group);
            }
        });
        documents.forEach(([key, storedValue]) => {
            if (/^(p3_[A-Za-z0-9_]+)__chunk_\d+$/.test(key)
                && BUSINESS_KEYS.has(key.match(/^(p3_[A-Za-z0-9_]+)__chunk_\d+$/)[1])) return;
            if (!isBusinessKey(key) || typeof storedValue !== "string") return;
            remoteKeys.add(key);
            let value = storedValue;
            const count = getChunkCount(storedValue);
            if (count) {
                const chunks = chunkGroups.get(key);
                if (!chunks || chunks.size < count) return;
                value = Array.from({ length: count }, (_, index) => chunks.get(index) || "").join("");
            }
            if (pendingState.keys.has(key)) {
                if (pendingState.deleted.has(key)) {
                    if (localStorage.getItem(key) !== null) {
                        localStorage.removeItem(key);
                        changedCount += 1;
                    }
                    queueWrite(key, null);
                    return;
                }
                const localValue = localStorage.getItem(key);
                if (localValue !== null) {
                    value = localValue;
                    queueWrite(key, localValue);
                }
            }
            if (localStorage.getItem(key) !== value) {
                localStorage.setItem(key, value);
                changedCount += 1;
            }
        });
        if (firstSnapshot) {
            for (const [key] of readLocalBusinessData()) {
                if (pendingState.keys.has(key)) {
                    queueWrite(key, localStorage.getItem(key));
                } else if (!remoteKeys.has(key)) {
                    localStorage.removeItem(key);
                }
            }
            for (const key of pendingState.keys) {
                if (remoteKeys.has(key)) continue;
                queueWrite(key, pendingState.deleted.has(key) ? null : localStorage.getItem(key));
            }
        } else {
            snapshot.docChanges().forEach(change => {
                if (change.type === "removed"
                    && isBusinessKey(change.doc.id)
                    && localStorage.getItem(change.doc.id) !== null) {
                    if (pendingState.keys.has(change.doc.id)) {
                        queueWrite(change.doc.id, localStorage.getItem(change.doc.id));
                    } else {
                        localStorage.removeItem(change.doc.id);
                        changedCount += 1;
                    }
                }
            });
        }
    } finally {
        applyingRemoteChanges = false;
    }
    return changedCount;
}

async function startSync(user) {
    activeUid = user.uid;
    syncReady = false;
    pendingWrites.clear();
    showSyncNotice("Connecting this account's business data...");

    const alreadyInitialized = await claimInitialSync(user.uid);
    if (alreadyInitialized === null) {
        activeUid = "";
        showSyncNotice("Cloud sync was not started. Your data remains on this device.");
        return false;
    }

    const dataReference = collection(db, "users", user.uid, "appData");
    await new Promise((resolve, reject) => {
        let firstSnapshot = true;
        const timeout = window.setTimeout(() => reject(new Error("Cloud sync did not respond in time.")), 20000);
        unsubscribeData = onSnapshot(dataReference, snapshot => {
            if (firstSnapshot && snapshot.metadata.fromCache) return;
            const wasFirstSnapshot = firstSnapshot;
            firstSnapshot = false;
            const changedCount = applySnapshot(snapshot, wasFirstSnapshot);
            if (wasFirstSnapshot) {
                window.clearTimeout(timeout);
                syncReady = true;
                void flushWrites();
                showSyncNotice("Business data is syncing across devices.");
                resolve();
            } else if (changedCount) {
                const now = Date.now();
                if (now - latestRemoteChangeAt > 1500) {
                    latestRemoteChangeAt = now;
                    showSyncNotice("Business data changed on another device. Reload to refresh this page.", false, true);
                }
            }
        }, error => {
            window.clearTimeout(timeout);
            reject(error);
        });
    });
    return true;
}

function stopSync() {
    window.clearInterval(catalogTimer);
    syncReady = false;
    activeUid = "";
    pendingWrites.clear();
    window.clearTimeout(flushTimer);
    if (unsubscribeData) unsubscribeData();
    unsubscribeData = null;
}

installStorageSync();
window.easyReceiptSignOut = async () => {
    window.clearTimeout(flushTimer);
    await flushWrites();
    if (pendingWrites.size) throw new Error("Pending business data could not be synced.");
    await signOut(auth);
};
window.easyReceiptSetStorageMode = async mode => {
    if (!["local", "cloud"].includes(mode)) throw new Error("Choose local or cloud storage.");
    if (mode === "local") {
        if (activeUid) {
            window.clearTimeout(flushTimer);
            await flushWrites();
            if (pendingWrites.size) throw new Error("Cloud changes are still pending. Keep cloud storage selected and try again.");
        }
        stopSync();
        if (authenticatedUser) showSyncNotice("Local storage selected. This device will not sync business data to the cloud.");
        else hideSyncNotice();
        return "local";
    }
    if (!authenticatedUser) return "sign-in-required";
    if (activeUid === authenticatedUser.uid && syncReady) return "cloud";

    for (const [key] of readLocalBusinessData()) markPending(authenticatedUser.uid, key, false);
    try {
        const started = await startSync(authenticatedUser);
        if (!started) throw new Error("Cloud sync was not enabled because its setup was declined.");
    } catch (error) {
        stopSync();
        throw error;
    }
    return "cloud";
};
window.easyReceiptSignInWithGoogle = idToken =>
    signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
window.easyReceiptPublishStatement = async payload => {
    if (!activeUid || !syncReady) throw new Error("Sign in and enable Cloud storage to share a statement.");
    if (!payload || payload.v !== 1 || !Array.isArray(payload.entries) || !payload.entries.length) {
        throw new Error("No statement entries were selected.");
    }
    const serialized = JSON.stringify(payload);
    if (new TextEncoder().encode(serialized).length > 700000 || serialized.length > 200000) {
        throw new Error("This statement is too large to share in one link. Select fewer entries.");
    }
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const token = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    await setDoc(doc(db, "statementShares", token), { ownerUid: activeUid, payload: serialized });
    return `https://www.receipts.lat/shared-statement.html#${token}`;
};
window.easyReceiptPublishReceipt = async (payload, allowExisting = false) => {
    if (!activeUid || !syncReady) {
        throw new Error("Sign in and enable Cloud storage to publish a short receipt link.");
    }
    if (!payload || payload.v !== 1 || typeof payload.id !== "string"
        || !/^\d{8}-\d{3,}$/.test(payload.id) || !Array.isArray(payload.items)
        || payload.items.length > 500) {
        throw new Error("The receipt data is invalid and cannot be published.");
    }
    const ownerUid = activeUid;
    const serializedPayload = JSON.stringify(payload);
    if (serializedPayload.length > 200000) {
        throw new Error("This receipt is too large to publish as a short link.");
    }
    const receiptReference = doc(db, "receiptShares", payload.id);
    const receiptData = {
        ownerUid,
        receiptRef: payload.id,
        payload: serializedPayload
    };
    const existing = await getDoc(receiptReference);
    if (existing.exists()) {
        const existingData = existing.data();
        if (existingData.ownerUid === ownerUid
            && (allowExisting || existingData.payload === serializedPayload)) return;
        throw new Error("This receipt reference is already assigned to another saved receipt.");
    }
    try {
        await setDoc(receiptReference, receiptData);
    } catch (error) {
        const racedReceipt = await getDoc(receiptReference);
        if (racedReceipt.exists()
            && racedReceipt.data().ownerUid === ownerUid
            && (allowExisting || racedReceipt.data().payload === serializedPayload)) return;
        throw error;
    }
};

onAuthStateChanged(auth, user => {
    stopSync();
    authenticatedUser = user;
    window.easyReceiptHasAuthAccount = Boolean(user);
    staffContext = null;
    window.easyReceiptStaff = null;
    const run = ++authRun;
    if (!user) {
        if (getStorageMode() === "local" || hasVerifiedSavedEmail()) {
            hideSyncNotice();
            return;
        }
        showSignInPrompt("Sign in with your Easy Receipt account to sync business data across devices.");
        return;
    }
    hideSyncNotice();
    void (async () => {
        const staff = await loadStaffRecord(user);
        if (run !== authRun) return;
        if (staff && staff.active !== true) {
            showSyncNotice("This cashier account has been deactivated by the business owner.", true);
            await signOut(auth);
            window.setTimeout(() => window.location.replace(new URL("login.html", import.meta.url).href), 1500);
            return;
        }
        if (staff) {
            staffContext = { ownerUid: staff.ownerUid, name: staff.name || user.displayName || user.email };
            window.easyReceiptStaff = staffContext;
            document.querySelectorAll(".workspace-link, .brand-lockup").forEach(link => {
                if (link.classList.contains("workspace-link")) link.classList.add("hidden");
                else link.removeAttribute("href");
            });
            document.getElementById("staffBar")?.classList.remove("hidden");
            document.getElementById("staffSignOut")?.addEventListener("click", async () => {
                try {
                    await window.easyReceiptSignOut();
                    window.location.replace(new URL("login.html", import.meta.url).href);
                } catch (error) {
                    showSyncNotice(`Could not sign out: ${error.message}`, true);
                }
            });
            if (!/\/sales\.html$/i.test(window.location.pathname)) {
                window.location.replace(new URL("sales.html", import.meta.url).href);
                return;
            }
        }
        resetDeviceIfAccountChanged(user.uid);
        const displayLabel = (staff && staff.name) || user.displayName || user.email || "Cashier";
        let savedProfile = null;
        try {
            savedProfile = JSON.parse(localStorage.getItem("p3_user_profile") || "null");
        } catch (error) {
            console.error("Could not read the saved profile while signing in.", error);
        }
        const keepManualProfile = savedProfile?.provider === "manual"
            && String(savedProfile.email || "").trim().toLowerCase() === String(user.email || "").trim().toLowerCase();
        localStorage.setItem("p3_user_profile", JSON.stringify({
            ...(keepManualProfile ? savedProfile : {}),
            name: keepManualProfile ? savedProfile.name : displayLabel,
            email: user.email || "",
            picture: (keepManualProfile && savedProfile.picture) || user.photoURL || null,
            provider: user.providerData[0]?.providerId || "firebase",
            emailVerified: user.emailVerified,
            role: staff ? "Cashier" : keepManualProfile ? savedProfile.role : undefined
        }));
        window.authManager?.setEmailVerificationState(user.emailVerified);
        const displayName = document.getElementById("user-display-name");
        if (displayName) displayName.textContent = displayLabel;
        const staffName = document.getElementById("staffName");
        if (staffName) staffName.textContent = displayLabel;

        if (!staffContext && getStorageMode() === "local") {
            showSyncNotice("Local storage selected. This device will not sync business data to the cloud.");
            return;
        }

        try {
            if (staffContext) {
                const changed = await refreshOwnerCatalog(staffContext.ownerUid);
                if (run !== authRun) return;
                if (changed && !sessionStorage.getItem("p3_catalog_loaded")) {
                    sessionStorage.setItem("p3_catalog_loaded", "1");
                    window.location.reload();
                    return;
                }
                startCatalogRefresh(staffContext.ownerUid);
            }
            await startSync(user);
        } catch (error) {
            console.error("Easy Receipt cloud sync could not start.", error);
            stopSync();
            showSyncNotice(`Cloud sync could not start: ${error.message} Your local data remains on this device.`, true);
        }
    })();
});
