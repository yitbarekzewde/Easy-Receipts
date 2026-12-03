const APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycby7yEM8uurq1uAogomMp_f6FYK4cYf5A2HV9YJSwiBvsbBrNNAVwbFbosbAis8SfuG4/exec';


const CUSTOMER_RECEIPT_APPS_SCRIPT_URL = APPS_SCRIPT_URL;
const SUPPORT_ATTACHMENTS_APPS_SCRIPT_URL = APPS_SCRIPT_URL;
let allowDeviceBackExit = false;
// A receipt keeps this placeholder until Finish, so the daily counter only advances for finished receipts.
const RECEIPT_REF_PENDING = 'Pending';

function msg(message, type = 'info') {
    const existing = document.getElementById('app-message');
    if (existing) existing.remove();
    const notice = document.createElement('div');
    notice.id = 'app-message';
    notice.textContent = message;
    notice.style.cssText = `position:fixed;top:20px;right:20px;z-index:1000000;max-width:360px;padding:12px 16px;border-radius:8px;color:#fff;background:${type === 'error' ? '#dc2626' : '#16a34a'};box-shadow:0 8px 20px rgba(15,23,42,.18);font:600 14px/1.4 sans-serif;`;
    document.body.appendChild(notice);
    setTimeout(() => notice.remove(), 4000);
}

window.msg = msg;
window.alert = msg;

function findSameDayDuplicateReceipt(candidate, receipts, today = new Date()) {
    if (!Array.isArray(receipts)) return null;
    const dayKey = value => {
        const date = value instanceof Date ? value : new Date(value);
        if (!Number.isFinite(date.getTime())) return '';
        return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    };
    const currentDay = dayKey(today);
    const itemSignature = items => {
        if (!Array.isArray(items) || !items.length) return '';
        const quantities = new Map();
        for (const item of items) {
            const identity = String(item?.barcode || item?.name || '').trim().toLowerCase();
            const quantity = Number(item?.qty ?? item?.quantity);
            const price = Number(item?.price ?? item?.unitPrice);
            if (!identity || !Number.isFinite(quantity) || !Number.isFinite(price)) return '';
            const key = `${identity}\u0000${Math.round(price * 100)}`;
            quantities.set(key, (quantities.get(key) || 0) + quantity);
        }
        return JSON.stringify([...quantities.entries()].sort(([left], [right]) => left.localeCompare(right)));
    };
    const customer = String(candidate.client || candidate.customer || '').trim().toLowerCase();
    const signature = itemSignature(candidate.items);
    const total = Math.round(Number(candidate.total) * 100);
    if (!currentDay || !customer || !signature || !Number.isFinite(total)) return null;

    return receipts.find(receipt =>
        receipt && typeof receipt === 'object'
        && String(receipt.client || receipt.customer || '').trim().toLowerCase() === customer
        && dayKey(receipt.createdAt || receipt.timestamp) === currentDay
        && Math.round(Number(receipt.total) * 100) === total
        && itemSignature(receipt.cartSnapshot || receipt.items || receipt.cart) === signature
    ) || null;
}

function buildDuplicateReceiptConfirmationMessage(customerName, receipt) {
    const items = receipt.cartSnapshot || receipt.items || receipt.cart;
    const itemLines = items.map(item => {
        const quantity = Number(item.qty ?? item.quantity);
        const price = Number(item.price ?? item.unitPrice);
        const name = String(item.name || item.barcode || 'Item').replace(/[\r\n]+/g, ' ');
        return `- ${name}: Qty ${quantity}, each R ${price.toFixed(2)}, total R ${(quantity * price).toFixed(2)}`;
    });
    const name = String(customerName).trim().replace(/[\r\n]+/g, ' ');
    return [
        `Today you already added these items for ${name}:`,
        ...itemLines,
        `Total price: R ${Number(receipt.total).toFixed(2)}`,
        '',
        'Do you want to add them again?'
    ].join('\n');
}

function buildNewReceiptConfirmationMessage(customerName, items, total) {
    const itemLines = items.map(item => {
        const quantity = Number(item.qty ?? item.quantity);
        const price = Number(item.price ?? item.unitPrice);
        const name = String(item.name || item.barcode || 'Item').replace(/[\r\n]+/g, ' ');
        return `- ${name}: Qty ${quantity}, each R ${price.toFixed(2)}, total R ${(quantity * price).toFixed(2)}`;
    });
    const name = String(customerName).trim().replace(/[\r\n]+/g, ' ');
    return [
        `New receipt preview for ${name}:`,
        ...itemLines,
        `Total price: R ${Number(total).toFixed(2)}`,
        '',
        `Add these items to ${name}'s transaction history?`
    ].join('\n');
}

function nextDailyReceiptReference(date = new Date()) {
    const day = String(date.getDate()).padStart(2, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const year = String(date.getFullYear());
    const dateKey = `${year}${month}${day}`;
    let sequences;
    try {
        sequences = JSON.parse(localStorage.getItem('p3_receipt_sequences') || '{}');
    } catch (error) {
        console.error('Could not read the daily receipt sequence.', error);
        throw new Error('Receipt number could not be generated from the saved sequence.');
    }
    if (!sequences || typeof sequences !== 'object' || Array.isArray(sequences)) {
        throw new Error('The saved daily receipt sequence is invalid.');
    }
    const savedCount = Number(sequences[dateKey]) || 0;
    const datePrefix = `${day}${month}${year}-`;
    const snapshots = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
    const recordedCount = Array.isArray(snapshots)
        ? snapshots.reduce((max, snapshot) => {
            const match = String(snapshot.receiptRef || '').match(new RegExp(`^${datePrefix}(\\d+)$`));
            return match ? Math.max(max, Number(match[1])) : max;
        }, 0)
        : 0;
    const nextCount = Math.max(savedCount, recordedCount) + 1;
    sequences[dateKey] = nextCount;
    localStorage.setItem('p3_receipt_sequences', JSON.stringify(sequences));
    return `${datePrefix}${String(nextCount).padStart(3, '0')}`;
}

// ─── 1. AUTHENTICATION & LOCAL PROFILE MANAGER ───────────────────────────────
class AuthManager {
    constructor() {
        this.currentUser = null;
        this.pendingSetupPic = null;
        this.pendingManualProfile = null;
        this.manualProfileRequestInProgress = false;
        this.pendingPhoneVerification = null;
        this.settings = this.getDefaultSettings();
    }
    getStoredProfile() { return JSON.parse(localStorage.getItem('p3_user_profile') || 'null'); }
    getDefaultSettings() {
        return {
            theme: 'system', accent: 'orange', density: 'comfortable',
            defaultTax: '0.00', defaultDiscount: '0.00',
            enableTax: true, enableDiscount: true, storageMode: 'cloud'
        };
    }
    getStoredSettings() {
        const defaults = this.getDefaultSettings();
        try {
            const saved = JSON.parse(localStorage.getItem('p3_app_settings') || 'null');
            if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return defaults;
            const themes = ['system', 'light', 'dark'];
            const accents = ['orange', 'blue', 'green', 'violet'];
            const densities = ['comfortable', 'compact'];
            const tax = Number(saved.defaultTax);
            const discount = Number(saved.defaultDiscount);
            return {
                theme: themes.includes(saved.theme) ? saved.theme : defaults.theme,
                accent: accents.includes(saved.accent) ? saved.accent : defaults.accent,
                density: densities.includes(saved.density) ? saved.density : defaults.density,
                defaultTax: Number.isFinite(tax) && tax >= 0 && tax <= 100 ? tax.toFixed(2) : defaults.defaultTax,
                defaultDiscount: Number.isFinite(discount) && discount >= 0 && discount <= 100 ? discount.toFixed(2) : defaults.defaultDiscount,
                enableTax: typeof saved.enableTax === 'boolean' ? saved.enableTax : defaults.enableTax,
                enableDiscount: typeof saved.enableDiscount === 'boolean' ? saved.enableDiscount : defaults.enableDiscount,
                storageMode: ['local', 'cloud'].includes(saved.storageMode) ? saved.storageMode : defaults.storageMode
            };
        } catch (error) {
            console.error('Could not read saved workspace preferences.', error);
            return defaults;
        }
    }
    loadSettings() {
        this.settings = this.getStoredSettings();
        this.applySettings(true);
        this.renderSettings();
    }
    applySettings(setDefaults) {
        const colors = { orange: '#f97316', blue: '#2563eb', green: '#059669', violet: '#7c3aed' };
        const wantsDark = this.settings.theme === 'dark'
            || (this.settings.theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
        document.body.dataset.theme = wantsDark ? 'dark' : 'light';
        document.documentElement.style.setProperty('--primary', colors[this.settings.accent] || colors.orange);
        document.body.classList.toggle('compact-mode', this.settings.density === 'compact');
        const taxInput = document.getElementById('tax');
        const discountInput = document.getElementById('discount');
        if (setDefaults && taxInput && (taxInput.value === '0.00' || taxInput.value === '')) {
            taxInput.value = this.settings.defaultTax;
        }
        if (setDefaults && discountInput && (discountInput.value === '0.00' || discountInput.value === '')) {
            discountInput.value = this.settings.defaultDiscount;
        }
        this.updateReceiptAdjustmentControls();
        this.updateDefaultAdjustmentSettingVisibility();
        if (typeof cartManager !== 'undefined') cartManager.updateUI();
    }
    updateReceiptAdjustmentControls() {
        const taxControl = document.getElementById('taxControl');
        const discountControl = document.getElementById('discountControl');
        const taxValue = document.getElementById('taxEditValue');
        const discountValue = document.getElementById('discountEditValue');
        const tax = Number(document.getElementById('tax')?.value || 0);
        const discount = Number(document.getElementById('discount')?.value || 0);
        taxControl?.classList.toggle('hidden', !this.settings.enableTax);
        discountControl?.classList.toggle('hidden', !this.settings.enableDiscount);
        if (taxValue) taxValue.textContent = `${tax.toFixed(2)}%`;
        if (discountValue) discountValue.textContent = `${discount.toFixed(2)}%`;
    }
    updateDefaultAdjustmentSettingVisibility() {
        const taxSetting = document.getElementById('defaultTaxSetting');
        const discountSetting = document.getElementById('defaultDiscountSetting');
        const enableTax = document.getElementById('settingEnableTax');
        const enableDiscount = document.getElementById('settingEnableDiscount');
        taxSetting?.classList.toggle('hidden', !(enableTax ? enableTax.checked : this.settings.enableTax));
        discountSetting?.classList.toggle('hidden', !(enableDiscount ? enableDiscount.checked : this.settings.enableDiscount));
    }
    renderSettings() {
        const theme = document.getElementById('settingTheme');
        const accent = document.getElementById('settingAccent');
        const density = document.getElementById('settingDensity');
        const tax = document.getElementById('settingDefaultTax');
        const discount = document.getElementById('settingDefaultDiscount');
        const enableTax = document.getElementById('settingEnableTax');
        const enableDiscount = document.getElementById('settingEnableDiscount');
        const storageMode = document.getElementById('settingStorageMode');
        if (theme) theme.value = this.settings.theme;
        if (accent) accent.value = this.settings.accent;
        if (density) density.value = this.settings.density;
        if (tax) tax.value = this.settings.defaultTax;
        if (discount) discount.value = this.settings.defaultDiscount;
        if (enableTax) enableTax.checked = this.settings.enableTax;
        if (enableDiscount) enableDiscount.checked = this.settings.enableDiscount;
        if (storageMode) storageMode.value = this.settings.storageMode;
        this.updateDefaultAdjustmentSettingVisibility();
    }
    async saveSettings() {
        const status = document.getElementById('settingsSaveStatus');
        const tax = Number(document.getElementById('settingDefaultTax')?.value);
        const discount = Number(document.getElementById('settingDefaultDiscount')?.value);
        if (!Number.isFinite(tax) || tax < 0 || tax > 100 || !Number.isFinite(discount) || discount < 0 || discount > 100) {
            if (status) {
                status.textContent = 'Enter default tax and discount values between 0 and 100%.';
                status.classList.add('account-status-error');
            }
            return;
        }
        const enableTax = document.getElementById('settingEnableTax')?.checked;
        const enableDiscount = document.getElementById('settingEnableDiscount')?.checked;
        const nextSettings = {
            theme: ['system', 'light', 'dark'].includes(document.getElementById('settingTheme')?.value) ? document.getElementById('settingTheme').value : 'system',
            accent: ['orange', 'blue', 'green', 'violet'].includes(document.getElementById('settingAccent')?.value) ? document.getElementById('settingAccent').value : 'orange',
            density: ['comfortable', 'compact'].includes(document.getElementById('settingDensity')?.value) ? document.getElementById('settingDensity').value : 'comfortable',
            defaultTax: tax.toFixed(2),
            defaultDiscount: discount.toFixed(2),
            enableTax: typeof enableTax === 'boolean' ? enableTax : this.settings.enableTax,
            enableDiscount: typeof enableDiscount === 'boolean' ? enableDiscount : this.settings.enableDiscount,
            storageMode: ['local', 'cloud'].includes(document.getElementById('settingStorageMode')?.value) ? document.getElementById('settingStorageMode').value : 'cloud'
        };
        const previousSettings = this.settings;
        try {
            localStorage.setItem('p3_app_settings', JSON.stringify(nextSettings));
            const storageStatus = await window.easyReceiptSetStorageMode?.(nextSettings.storageMode);
            this.settings = nextSettings;
            this.applySettings(false);
            if (status) {
                status.textContent = storageStatus === 'sign-in-required'
                    ? 'Preferences saved. Sign in to sync business data to the cloud.'
                    : nextSettings.storageMode === 'local'
                        ? 'Preferences saved. Business data will stay on this device.'
                        : 'Preferences saved. Business data will sync to the cloud.';
                status.classList.remove('account-status-error');
            }
        } catch (error) {
            console.error('Could not save workspace preferences.', error);
            try {
                localStorage.setItem('p3_app_settings', JSON.stringify(previousSettings));
            } catch (restoreError) {
                console.error('Could not restore workspace preferences after a storage change failed.', restoreError);
            }
            this.settings = previousSettings;
            this.applySettings(false);
            this.renderSettings();
            if (status) {
                status.textContent = `Preferences could not be saved: ${error.message}`;
                status.classList.add('account-status-error');
            }
            return;
        }
    }
    async resetSettings() {
        const defaults = this.getDefaultSettings();
        const previousSettings = this.settings;
        try {
            localStorage.setItem('p3_app_settings', JSON.stringify(defaults));
            const storageStatus = await window.easyReceiptSetStorageMode?.(defaults.storageMode);
            this.settings = defaults;
            this.applySettings(false);
            this.renderSettings();
            const status = document.getElementById('settingsSaveStatus');
            if (status) {
                status.textContent = storageStatus === 'sign-in-required'
                    ? 'Default preferences restored. Sign in to sync business data to the cloud.'
                    : 'Default preferences restored.';
                status.classList.remove('account-status-error');
            }
        } catch (error) {
            console.error('Could not restore workspace preferences.', error);
            try {
                localStorage.setItem('p3_app_settings', JSON.stringify(previousSettings));
            } catch (restoreError) {
                console.error('Could not restore workspace preferences after a storage change failed.', restoreError);
            }
            this.settings = previousSettings;
            this.applySettings(false);
            this.renderSettings();
            const status = document.getElementById('settingsSaveStatus');
            if (status) {
                status.textContent = `Default preferences could not be restored: ${error.message}`;
                status.classList.add('account-status-error');
            }
            return;
        }
    }
    showAccountTab(tab) {
        const panels = { profile: 'account-profile-panel', settings: 'account-settings-panel', team: 'account-team-panel' };
        const selected = panels[tab] ? tab : 'profile';
        Object.entries(panels).forEach(([name, panelId]) => {
            const active = name === selected;
            document.getElementById(panelId)?.classList.toggle('hidden', !active);
            const tabButton = document.getElementById(`account-tab-${name}`);
            tabButton?.classList.toggle('active', active);
            tabButton?.setAttribute('aria-selected', String(active));
        });
        if (selected === 'settings') this.renderSettings();
        if (selected === 'team') window.teamManager?.refresh();
    }
    saveProfileDetails(event) {
        event.preventDefault();
        if (!this.currentUser) return alert('Sign in or create a profile before saving account details.');
        const name = document.getElementById('accountDisplayName').value.trim();
        if (!name) return alert('Display name is required.');
        const phone = document.getElementById('accountPhone').value.trim();
        const phoneChanged = phone !== String(this.currentUser.phone || '').trim();
        const phoneNeedsVerification = Boolean(phone && (phoneChanged || !this.currentUser.phoneVerified));
        if (phone && (phoneChanged || !this.currentUser.phoneVerified)) {
            const status = document.getElementById('phoneVerificationStatus');
            if (status) {
                status.textContent = 'This phone number is not verified. You can verify it now or save it and verify later.';
                status.classList.remove('account-status-error');
            }
            if (!confirm('This phone number has not been verified. Save it now and verify it later?')) return;
        }
        const updates = {
            ...this.currentUser,
            name,
            businessName: document.getElementById('accountBusinessName').value.trim(),
            phone,
            phoneVerified: phone && !phoneChanged ? Boolean(this.currentUser.phoneVerified) : false,
            role: document.getElementById('accountRole').value
        };
        if (this.currentUser.provider === 'manual') {
            updates.email = document.getElementById('accountEmail').value.trim();
        }
        this.saveProfile({
            ...updates
        });
        const status = document.getElementById('profileSaveStatus');
        if (status) {
            status.textContent = phoneNeedsVerification
                ? 'Profile saved. Your phone number is unverified; you can verify it later.'
                : 'Profile saved on this device.';
        }
    }
    normalizePhoneForVerification(phone) {
        const normalized = String(phone || '').trim().replace(/[\s()-]/g, '');
        if (!normalized.startsWith('+') || !/^\+[0-9]{8,15}$/.test(normalized)) return null;
        return normalized;
    }
    resetPhoneVerification() {
        const phone = document.getElementById('accountPhone')?.value.trim();
        this.pendingPhoneVerification = null;
        document.getElementById('phoneVerificationPanel')?.setAttribute('hidden', '');
        const code = document.getElementById('accountPhoneCode');
        if (code) code.value = '';
        const status = document.getElementById('phoneVerificationStatus');
        if (status) {
            status.textContent = phone ? 'Phone number changed. Verify it before saving.' : '';
            status.classList.toggle('account-status-error', Boolean(phone));
        }
    }
    async sendPhoneVerification() {
        const input = document.getElementById('accountPhone');
        const phone = this.normalizePhoneForVerification(input?.value);
        const status = document.getElementById('phoneVerificationStatus');
        const button = document.getElementById('sendPhoneVerification');
        if (!phone) {
            if (status) {
                status.textContent = 'Enter a phone number in international format, for example +27 82 000 0000.';
                status.classList.add('account-status-error');
            }
            input?.focus();
            return;
        }
        if (button) button.disabled = true;
        try {
            const response = await fetch(APPS_SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({ action: 'sendPhoneOTP', phone })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.message || 'Could not send the SMS code.');
            this.pendingPhoneVerification = phone;
            document.getElementById('phoneVerificationPanel').hidden = false;
            document.getElementById('accountPhoneCode').disabled = false;
            if (status) {
                status.textContent = `SMS verification code sent to ${phone}.`;
                status.classList.remove('account-status-error');
            }
            document.getElementById('accountPhoneCode')?.focus();
        } catch (error) {
            if (status) {
                status.textContent = error.message || 'Could not send the SMS code.';
                status.classList.add('account-status-error');
            }
        } finally {
            if (button) button.disabled = false;
        }
    }
    async confirmPhoneVerification() {
        const phone = this.pendingPhoneVerification;
        const code = document.getElementById('accountPhoneCode')?.value.trim();
        const status = document.getElementById('phoneVerificationStatus');
        if (!phone) return alert('Request an SMS verification code first.');
        if (!/^\d{6}$/.test(code || '')) {
            if (status) status.textContent = 'Enter the 6-digit SMS code.';
            return;
        }
        const button = document.getElementById('confirmPhoneVerification');
        if (button) button.disabled = true;
        try {
            const response = await fetch(APPS_SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({ action: 'verifyPhoneOTP', phone, otp: code })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.message || 'Phone verification failed.');
            this.currentUser = {
                ...this.currentUser,
                phone,
                phoneVerified: true
            };
            this.saveProfile(this.currentUser);
            document.getElementById('phoneVerificationPanel').hidden = true;
            if (status) {
                status.textContent = 'Phone number verified.';
                status.classList.remove('account-status-error');
            }
            this.pendingPhoneVerification = null;
        } catch (error) {
            if (status) {
                status.textContent = error.message || 'Phone verification failed.';
                status.classList.add('account-status-error');
            }
        } finally {
            if (button) button.disabled = false;
        }
    }
    downloadProfile() {
        if (!this.currentUser) return alert('There is no profile to export.');
        const profile = { ...this.currentUser };
        delete profile.picture;
        const blob = new Blob([JSON.stringify(profile, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${(profile.name || 'easy-receipt-profile').replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}-profile.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    saveProfile(profileObj) {
        this.currentUser = profileObj;
        localStorage.setItem('p3_user_profile', JSON.stringify(profileObj));
        window.easyReceiptRefreshSignInPrompt?.();
        this.updateAuthControls();
        document.getElementById('user-display-name').innerText = profileObj.name || 'Cashier';
        
        const profName = document.getElementById('prof-name');
        const profEmail = document.getElementById('prof-email');
        if (profName) profName.innerText = profileObj.name || '';
        if (profEmail) profEmail.innerText = profileObj.email || '';
        this.renderEmailVerificationNotice(profileObj);
        const profUserId = document.getElementById('prof-user-id');
        if (profUserId) {
            const code = window.UserCode && (profileObj.email || profileObj.name)
                ? window.UserCode.forUser({ email: profileObj.email, username: profileObj.name }) : '';
            profUserId.innerText = code ? 'User ID: ' + code : '';
        }
        const displayName = document.getElementById('accountDisplayName');
        const email = document.getElementById('accountEmail');
        const emailHint = document.getElementById('accountEmailHint');
        const businessName = document.getElementById('accountBusinessName');
        const phone = document.getElementById('accountPhone');
        const role = document.getElementById('accountRole');
        if (displayName) displayName.value = profileObj.name || '';
        if (email) {
            email.value = profileObj.email || '';
            email.readOnly = profileObj.provider !== 'manual';
        }
        if (emailHint) {
            emailHint.textContent = profileObj.provider === 'manual'
                ? 'Profile contact email, stored on this device.'
                : 'Sign-in email managed by your identity provider.';
        }
        if (businessName) businessName.value = profileObj.businessName || '';
        if (phone) phone.value = profileObj.phone || '';
        if (role) role.value = ['Owner', 'Manager', 'Cashier'].includes(profileObj.role) ? profileObj.role : 'Owner';
        
        this.applyAvatarEverywhere(profileObj.picture || null);
    }
    renderEmailVerificationNotice(profileObj = this.currentUser) {
        const notice = document.getElementById('emailVerificationNotice');
        const message = document.getElementById('emailVerificationMessage');
        const status = document.getElementById('emailVerificationStatus');
        const needsVerification = window.easyReceiptHasAuthAccount === true
            && profileObj?.emailVerified === false
            && Boolean(profileObj.email);
        if (notice) notice.hidden = !needsVerification;
        if (message) message.textContent = needsVerification
            ? `Dear ${profileObj.name || 'user'}, your email is not verified. Please verify your email now.`
            : '';
        if (!needsVerification && status) {
            status.textContent = '';
            status.classList.remove('account-status-error');
        }
    }
    setEmailVerificationState(emailVerified) {
        if (!this.currentUser) return;
        this.currentUser = { ...this.currentUser, emailVerified: Boolean(emailVerified) };
        localStorage.setItem('p3_user_profile', JSON.stringify(this.currentUser));
        window.easyReceiptRefreshSignInPrompt?.();
        this.renderEmailVerificationNotice();
        if (emailVerified || this.currentUser.provider !== 'manual') {
            document.querySelector('.manual-google-notice')?.remove();
        } else {
            this.showManualGoogleSignInNotice();
        }
    }
    async sendVerificationEmail() {
        const button = document.querySelector('#emailVerificationNotice button');
        const status = document.getElementById('emailVerificationStatus');
        if (!window.easyReceiptSendVerificationEmail) {
            if (status) {
                status.textContent = 'Email verification is not ready. Please reload and try again.';
                status.classList.add('account-status-error');
            }
            return;
        }
        if (button) button.disabled = true;
        if (status) {
            status.textContent = 'Sending verification email...';
            status.classList.remove('account-status-error');
        }
        try {
            const sent = await window.easyReceiptSendVerificationEmail();
            if (status) status.textContent = sent
                ? 'Verification email sent. Check your inbox and click the link.'
                : 'Your email is already verified.';
            if (!sent) this.setEmailVerificationState(true);
        } catch (error) {
            console.error('Could not send verification email.', error);
            if (status) {
                status.textContent = error.message || 'Could not send verification email. Please try again.';
                status.classList.add('account-status-error');
            }
        } finally {
            if (button) button.disabled = false;
        }
    }
    loadUserData() {
        this.loadSettings();
        const saved = this.getStoredProfile();
        if (saved && saved.name && saved.email) {
            this.saveProfile(saved);
            document.getElementById('profile-setup-view').style.display = 'none';
            document.getElementById('profile-active-view').classList.remove('hidden');
            if (saved.provider === 'manual' && saved.emailVerified === false) this.showManualGoogleSignInNotice();
        } else { 
            this.currentUser = null; 
            document.getElementById('user-display-name').innerText = "Guest Cashier"; 
            this.applyAvatarEverywhere(null); 
            document.getElementById('profile-setup-view').style.display = 'block';
            document.getElementById('profile-active-view').classList.add('hidden');
        }
        this.updateAuthControls();
    }
    updateAuthControls() {
        const isAuthenticated = Boolean(this.currentUser || localStorage.getItem('isLoggedIn') === 'true');
        ['register-account-menu', 'login-register-button'].forEach(id => {
            const control = document.getElementById(id);
            if (control) control.classList.toggle('hidden', isAuthenticated);
        });
        const loginPrompt = document.getElementById('login');
        if (loginPrompt) loginPrompt.classList.toggle('hidden', isAuthenticated);
    }
    switchTab(tabName) {
        document.querySelectorAll('.auth-tab').forEach(tab => tab.classList.remove('active'));
        document.querySelectorAll('.auth-panel').forEach(panel => panel.classList.remove('active'));
        const tab = document.querySelector(`.auth-tab[onclick*="'${tabName}'"]`);
        const panel = document.getElementById(`tab-${tabName}`);
        if (tab) tab.classList.add('active');
        if (panel) panel.classList.add('active');
    }
    showManualGoogleSignInNotice() {
        if (this.currentUser?.provider !== 'manual' || this.currentUser.emailVerified !== false) {
            document.querySelector('.manual-google-notice')?.remove();
            return;
        }
        document.querySelector('.manual-google-notice')?.remove();
        const notice = document.createElement('div');
        notice.className = 'manual-google-notice';
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-label', 'Google sign-in suggestion');
        const icon = document.createElement('span');
        icon.className = 'manual-google-notice__icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = '<i class="fab fa-google"></i>';
        const content = document.createElement('div');
        content.className = 'manual-google-notice__content';
        const title = document.createElement('strong');
        title.className = 'manual-google-notice__title';
        title.textContent = 'Make signing in easier';
        const message = document.createElement('span');
        message.className = 'manual-google-notice__message';
        message.textContent = 'Connect Google sign-in with the same email for easier access. Google verifies your sign-in email.';
        content.append(title, message);
        const actions = document.createElement('div');
        actions.className = 'manual-google-notice__actions';
        const connect = document.createElement('button');
        connect.type = 'button';
        connect.className = 'manual-google-notice__connect';
        connect.textContent = 'Connect Google';
        connect.addEventListener('click', () => {
            notice.remove();
            this.openAuthModal('google');
        });
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'manual-google-notice__dismiss';
        dismiss.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i><span class="visually-hidden">Dismiss</span>';
        dismiss.setAttribute('aria-label', 'Dismiss Google sign-in notice');
        dismiss.addEventListener('click', () => notice.remove());
        actions.append(connect, dismiss);
        notice.append(icon, content, actions);
        document.body.appendChild(notice);
    }
    applyAvatarEverywhere(src) {
        this.setAvatar('nav-avatar-img', 'nav-avatar-icon', src);
        this.setAvatar('modal-avatar-img', 'modal-avatar-icon', src);
        this.setAvatar('setup-avatar-img', 'setup-avatar-icon', src);
    }
    setAvatar(imgId, iconId, src) {
        const img = document.getElementById(imgId), icon = document.getElementById(iconId);
        if (!img || !icon) return;
        if (src) { img.src = src; img.classList.add('loaded'); icon.style.display = 'none'; }
        else { img.src = ''; img.classList.remove('loaded'); icon.style.display = ''; }
    }
    handleSetupPicUpload(e) {
        const file = e.target.files[0]; if (!file) return;
        const reader = new FileReader();
        reader.onload = ev => { this.pendingSetupPic = ev.target.result; this.setAvatar('setup-avatar-img', 'setup-avatar-icon', this.pendingSetupPic); };
        reader.readAsDataURL(file);
    }
    handlePicUpload(e) {
        const file = e.target.files[0]; if (!file || !this.currentUser) return;
        const reader = new FileReader();
        reader.onload = ev => { this.currentUser.picture = ev.target.result; localStorage.setItem('p3_user_profile', JSON.stringify(this.currentUser)); this.applyAvatarEverywhere(this.currentUser.picture); };
        reader.readAsDataURL(file);
    }
    saveUpdatedName() {
        const newName = document.getElementById('edit-name-input').value.trim();
        if (!newName || !this.currentUser) return;
        this.currentUser.name = newName;
        localStorage.setItem('p3_user_profile', JSON.stringify(this.currentUser));
        document.getElementById('user-display-name').innerText = newName;
        document.getElementById('prof-name').innerText = newName;
        document.getElementById('profileNameMenuPanel')?.classList.add('hidden');
        alert("Name updated!");
    }
    toggleNameMenu(event) {
        event?.stopPropagation();
        const panel = document.getElementById('profileNameMenuPanel');
        if (!panel) return;
        panel.classList.toggle('hidden');
        if (!panel.classList.contains('hidden')) {
            const input = document.getElementById('edit-name-input');
            if (input) {
                input.value = this.currentUser?.name || '';
                input.focus();
            }
        }
    }
    async logoutUser() {
        if (!confirm("Are you sure you want to sign out?")) return;
        if (window.easyReceiptSignOut) {
            try {
                await window.easyReceiptSignOut();
            } catch (error) {
                console.error('Could not sign out of Firebase.', error);
                return alert('Could not sign out. Please check your connection and try again.');
            }
        }
        localStorage.removeItem('p3_user_profile');
        localStorage.removeItem('isLoggedIn');
        this.currentUser = null;
        document.getElementById('user-display-name').innerText = "Guest Cashier";
        this.applyAvatarEverywhere(null);
        document.getElementById('viewsModal').style.display = 'none';
        document.getElementById('profile-setup-view').style.display = 'block';
        document.getElementById('profile-active-view').classList.add('hidden');
        this.updateAuthControls();
        cartManager.updateUI();
    }
    async saveManualProfile(e) {
        e.preventDefault();
        const nameInput = document.getElementById('regName');
        const emailInput = document.getElementById('regEmail');
        if (!nameInput || !emailInput) return alert('Manual setup form is unavailable. Please reload the page.');
        const name = nameInput.value.trim(), email = emailInput.value.trim();
        if (!name || !email) return alert('Please fill in both name and email.');
        if (this.manualProfileRequestInProgress) return;
        if (this.pendingManualProfile && this.pendingManualProfile.email !== email.toLowerCase()) {
            this.resetManualProfileVerification();
        }
        if (this.pendingManualProfile) {
            return this.verifyManualProfileEmail();
        }

        const submitButton = document.querySelector('#profileForm button[type="submit"]');
        const status = document.getElementById('manualProfileVerificationStatus');
        this.manualProfileRequestInProgress = true;
        if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = 'Sending verification code...';
        }
        if (status) {
            status.textContent = '';
            status.classList.remove('account-status-error');
        }
        try {
            const response = await fetch(APPS_SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({ action: 'sendManualProfileOTP', email })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.message || 'Could not send the verification code.');
            this.pendingManualProfile = { name, email: email.toLowerCase(), picture: this.pendingSetupPic || null };
            const verificationPanel = document.getElementById('manualProfileVerification');
            verificationPanel.hidden = false;
            const codeInput = document.getElementById('regVerificationCode');
            codeInput.disabled = false;
            codeInput.required = true;
            nameInput.readOnly = true;
            emailInput.readOnly = true;
            this.startManualProfileResendCooldown(email.toLowerCase());
            if (submitButton) submitButton.textContent = 'Verify email and save profile';
            if (status) status.textContent = 'Verification code sent. Enter the code from your email to save your profile.';
        } catch (error) {
            if (status) {
                status.textContent = error.message || 'Could not send the verification code. Please try again.';
                status.classList.add('account-status-error');
            } else {
                alert(error.message || 'Could not send the verification code. Please try again.');
            }
        } finally {
            this.manualProfileRequestInProgress = false;
            if (submitButton) submitButton.disabled = false;
        }
    }
    async verifyManualProfileEmail() {
        if (!this.pendingManualProfile || this.manualProfileRequestInProgress) return;
        const code = document.getElementById('regVerificationCode').value.trim();
        const submitButton = document.querySelector('#profileForm button[type="submit"]');
        const status = document.getElementById('manualProfileVerificationStatus');
        this.manualProfileRequestInProgress = true;
        if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = 'Verifying email...';
        }
        if (status) {
            status.textContent = '';
            status.classList.remove('account-status-error');
        }
        try {
            const response = await fetch(APPS_SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({
                    action: 'verifyManualProfileOTP',
                    email: this.pendingManualProfile.email,
                    otp: code
                })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.message || 'Email verification failed.');

            const profile = this.pendingManualProfile;
            this.saveProfile({
                name: profile.name,
                email: profile.email,
                picture: profile.picture,
                provider: 'manual',
                emailVerified: true,
                role: 'Owner'
            });
            this.pendingManualProfile = null;
            this.pendingSetupPic = null;
            document.getElementById('profileForm').reset();
            document.getElementById('manualProfileVerification').hidden = true;
            document.getElementById('manualProfileVerificationStatus').textContent = '';
            document.getElementById('profile-setup-view').style.display = 'none';
            document.getElementById('profile-active-view').classList.remove('hidden');
            openView('profile');
            cartManager.updateUI();
        } catch (error) {
            if (status) {
                status.textContent = error.message || 'Email verification failed. Check the code and try again.';
                status.classList.add('account-status-error');
            }
        } finally {
            this.manualProfileRequestInProgress = false;
            if (submitButton && this.pendingManualProfile) {
                submitButton.disabled = false;
                submitButton.textContent = 'Verify email and save profile';
            }
        }
    }
    startManualProfileResendCooldown(email) {
        const resendButton = document.getElementById('resendManualProfileOtp');
        if (!resendButton) return;
        const key = `manual_otp_resend_until_${email.toLowerCase()}`;
        let until = Number(localStorage.getItem(key) || 0);
        if (!until) {
            until = Date.now() + 60000;
            localStorage.setItem(key, String(until));
        }
        if (this.manualProfileResendTimer) clearInterval(this.manualProfileResendTimer);
        const update = () => {
            const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
            resendButton.disabled = remaining > 0;
            resendButton.textContent = remaining > 0 ? `Resend code in ${remaining}s` : 'Resend code';
            if (remaining === 0) {
                clearInterval(this.manualProfileResendTimer);
                this.manualProfileResendTimer = null;
                localStorage.removeItem(key);
            }
        };
        update();
        this.manualProfileResendTimer = setInterval(update, 1000);
    }
    async resendManualProfileOTP() {
        if (!this.pendingManualProfile || this.manualProfileRequestInProgress) return;
        const resendButton = document.getElementById('resendManualProfileOtp');
        const status = document.getElementById('manualProfileVerificationStatus');
        if (resendButton?.disabled) return;
        this.manualProfileRequestInProgress = true;
        if (resendButton) {
            resendButton.disabled = true;
            resendButton.textContent = 'Sending...';
        }
        try {
            const response = await fetch(APPS_SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify({ action: 'sendManualProfileOTP', email: this.pendingManualProfile.email })
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.message || 'Could not resend the verification code.');
            this.startManualProfileResendCooldown(this.pendingManualProfile.email);
            if (status) {
                status.textContent = 'A new verification code was sent to your email.';
                status.classList.remove('account-status-error');
            }
        } catch (error) {
            if (status) {
                status.textContent = error.message || 'Could not resend the verification code.';
                status.classList.add('account-status-error');
            }
            if (resendButton) {
                resendButton.disabled = false;
                resendButton.textContent = 'Resend code';
            }
        } finally {
            this.manualProfileRequestInProgress = false;
        }
    }
    resetManualProfileVerification() {
        if (this.manualProfileResendTimer) {
            clearInterval(this.manualProfileResendTimer);
            this.manualProfileResendTimer = null;
        }
        const resendButton = document.getElementById('resendManualProfileOtp');
        if (resendButton) {
            resendButton.disabled = true;
            resendButton.textContent = 'Resend code';
        }
        this.pendingManualProfile = null;
        const nameInput = document.getElementById('regName');
        const emailInput = document.getElementById('regEmail');
        if (nameInput) nameInput.readOnly = false;
        if (emailInput) emailInput.readOnly = false;
        const verification = document.getElementById('manualProfileVerification');
        if (verification) verification.hidden = true;
        const codeInput = document.getElementById('regVerificationCode');
        if (codeInput) {
            codeInput.value = '';
            codeInput.disabled = true;
            codeInput.required = false;
        }
        const status = document.getElementById('manualProfileVerificationStatus');
        if (status) {
            status.textContent = '';
            status.classList.remove('account-status-error');
        }
        const submitButton = document.querySelector('#profileForm button[type="submit"]');
        if (submitButton) submitButton.textContent = 'Send verification code';
    }
    changeManualProfileDetails() {
        this.resetManualProfileVerification();
    }
    closeAuthModal() {
        const screen = document.getElementById('profileCustomerHistoryScreen');
        if (screen && !screen.hidden) customerManager.toggleProfileCustomerHistory(document.querySelector('.account-customer-toggle'));
        document.getElementById('authModal').style.display = 'none';
    }
    openAuthModal(section = 'profile') {
        document.getElementById('authModal').style.display = 'flex';
        if (this.currentUser && section === 'google' && this.currentUser.provider === 'manual') {
            document.getElementById('profile-active-view').classList.add('hidden');
            document.getElementById('profile-setup-view').style.display = 'block';
            document.getElementById('profile-setup-view').classList.remove('hidden');
            this.switchTab('google');
        } else if (this.currentUser) {
            document.getElementById('profile-setup-view').style.display = 'none';
            document.getElementById('profile-active-view').classList.remove('hidden');
            this.showAccountTab(section === 'settings' ? 'settings' : 'profile');
        } else {
            document.getElementById('profile-setup-view').style.display = 'block';
            document.getElementById('profile-active-view').classList.add('hidden');
        }
        customerManager.renderCustomersList();
    }
}


// ─── 2. STORE REGISTRY MANAGER ───────────────────────────────────────────────
class StoreManager {
    constructor() { this.savedStores = []; }
    initStoreManager() {
        const defaults = ["Tanala Mini Shop", "Easy Receipt", "My Supermarket"];
        this.savedStores = JSON.parse(localStorage.getItem('p3_saved_stores') || JSON.stringify(defaults));
        this.renderStoreSelect();
    }
    renderStoreSelect() {
        const select = document.getElementById('storeSelect');
        const storedStore = localStorage.getItem('p3_active_store');
        const selectedStore = this.savedStores.includes(storedStore)
            ? storedStore
            : this.savedStores.includes(select.value)
                ? select.value
                : this.savedStores[0];
        select.innerHTML = this.savedStores.map(s => `<option value="${s}">${s}</option>`).join('') + `<option value="ADD_NEW">➕ Add New Store...</option>`;
        if (selectedStore) select.value = selectedStore;
        cartManager.updateUI();
    }
    handleStoreChange() {
        const select = document.getElementById('storeSelect');
        if (select.value === "ADD_NEW") {
            const name = prompt("Enter the name of your new store:");
            if (name && name.trim()) {
                const clean = name.trim();
                if (!this.savedStores.includes(clean)) { this.savedStores.push(clean); localStorage.setItem('p3_saved_stores', JSON.stringify(this.savedStores)); }
                this.renderStoreSelect(); select.value = clean;
            } else { this.renderStoreSelect(); }
        }
        if (this.savedStores.includes(select.value)) localStorage.setItem('p3_active_store', select.value);
        cartManager.updateUI();
    }
}

// ─── CUSTOMER DATA & STRUCTURED HISTORY MATRIX (MATCHES IMAGE LAYOUT) ───────
class CustomerManager {
    getSavedCustomers() { return JSON.parse(localStorage.getItem('p3_saved_customers') || '[]'); }
    setSavedCustomers(customers) { localStorage.setItem('p3_saved_customers', JSON.stringify(customers)); }
    getDeletedCustomers() {
        const customers = JSON.parse(localStorage.getItem('p3_deleted_customers') || '[]');
        return Array.isArray(customers) ? customers.filter(customer => customer && typeof customer === 'object') : [];
    }
    setDeletedCustomers(customers) { localStorage.setItem('p3_deleted_customers', JSON.stringify(customers)); }

    processCustomerDeletionQueue() {
        const customers = this.getSavedCustomers();
        const now = Date.now();
        const deletionDelay = 72 * 60 * 60 * 1000;
        const expired = customers.filter(customer => {
            const requestedAt = Number(customer.deletionRequestedAt);
            return Number.isFinite(requestedAt) && requestedAt > 0 && now - requestedAt >= deletionDelay;
        });
        if (!expired.length) return false;

        const expiredCustomers = new Set(expired);
        const archived = this.getDeletedCustomers();
        expired.forEach(customer => archived.push({ ...customer, deletedAt: now }));
        this.setSavedCustomers(customers.filter(customer => !expiredCustomers.has(customer)));
        const activeCustomerId = localStorage.getItem('p3_active_customer');
        if (expired.some(customer => String(customer.id) === activeCustomerId)) {
            localStorage.removeItem('p3_active_customer');
        }
        this.setDeletedCustomers(archived);
        return true;
    }

    formatCustomerDeletionCountdown(deadline) {
        const seconds = Math.ceil(Math.max(0, Number(deadline) - Date.now()) / 1000);
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const remainingSeconds = seconds % 60;
        return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(remainingSeconds).padStart(2, '0')}s`;
    }

    updateCustomerDeletionCountdowns() {
        document.querySelectorAll?.('.customer-delete-countdown').forEach(element => {
            element.textContent = this.formatCustomerDeletionCountdown(element.dataset.deadline);
        });
    }

    syncCustomerDeletionTimer(hasPendingDeletions) {
        if (typeof window === 'undefined') return;
        if (hasPendingDeletions && !this.customerDeletionTimer) {
            this.customerDeletionTimer = window.setInterval(() => {
                if (this.processCustomerDeletionQueue()) {
                    this.renderCustomersList();
                    this.renderCustomerSuggestions();
                } else {
                    this.updateCustomerDeletionCountdowns();
                }
            }, 1000);
        } else if (!hasPendingDeletions && this.customerDeletionTimer) {
            window.clearInterval(this.customerDeletionTimer);
            this.customerDeletionTimer = null;
        }
    }

    getDuplicateTransactionHistoryIndices(customer) {
        const history = Array.isArray(customer.history) ? customer.history : [];
        const transactions = history.map((entry, index) => ({ entry, index }))
            .filter(({ entry }) => entry.type !== 'payment')
            .sort((left, right) => {
                const leftTime = Date.parse(left.entry.createdAt || left.entry.timestamp);
                const rightTime = Date.parse(right.entry.createdAt || right.entry.timestamp);
                const safeLeftTime = Number.isFinite(leftTime) ? leftTime : 0;
                const safeRightTime = Number.isFinite(rightTime) ? rightTime : 0;
                return safeLeftTime - safeRightTime || left.index - right.index;
            });
        const retained = [];
        const duplicateIndices = [];
        transactions.forEach(({ entry, index }) => {
            const timestamp = entry.createdAt || entry.timestamp;
            const prior = findSameDayDuplicateReceipt({
                client: customer.name,
                total: entry.total,
                items: entry.items
            }, retained, new Date(timestamp));
            if (prior) duplicateIndices.push(index);
            else retained.push({ ...entry, client: customer.name });
        });
        return duplicateIndices;
    }

    renderCustomerSuggestions() {
        this.processCustomerDeletionQueue();
        const select = document.getElementById('customerSelect');
        if (!select) return;
        const customers = this.getSavedCustomers();
        const selectedId = localStorage.getItem('p3_active_customer') || '';
        select.innerHTML = '<option value="">Select Customer...</option>'
            + customers.map(c => `<option value="${c.id}">${c.name}</option>`).join('')
            + '<option value="ADD_NEW">+ Add New Customer...</option>';
        select.value = customers.some(customer => String(customer.id) === selectedId) ? selectedId : '';
        const selectedCustomer = customers.find(customer => String(customer.id) === select.value);
        if (selectedCustomer) {
            document.getElementById('client').value = selectedCustomer.name;
            document.getElementById('customerEmail').value = selectedCustomer.email || '';
            document.getElementById('customerPhone').value = selectedCustomer.phone || '';
        } else {
            document.getElementById('client').value = '';
            document.getElementById('customerEmail').value = '';
            document.getElementById('customerPhone').value = '';
        }
        this.renderSelectedCustomerBalance(selectedCustomer);
    }
    renderSelectedCustomerBalance(customer = null) {
        const select = document.getElementById('customerSelect');
        const summary = document.getElementById('selectedCustomerBalance');
        if (!summary) return;
        const selected = customer || this.getSavedCustomers().find(item => String(item.id) === String(select?.value));
        if (!selected || !selected.name) {
            summary.classList.add('hidden');
            summary.textContent = '';
            return;
        }
        const due = Number(selected.due || 0);
        const deposit = Number(selected.deposit || 0);
        const balanceMarkup = due > 0
            ? `<span class="customer-balance-due">Due R ${due.toFixed(2)}</span>`
            : deposit > 0
                ? `<span class="customer-balance-deposit">Deposit R ${deposit.toFixed(2)}</span>`
                : '';
        summary.classList.remove('hidden');
        summary.innerHTML = `<span>${this.escapeHtml(selected.name)}</span>${balanceMarkup}`;
    }
    escapeHtml(value) {
        return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }
    constructor() { this.pendingCustomerPicture = null; this.customerPictureProcessing = false; this.renderCustomerSuggestions(); this.renderCustomersList();
       
    }

    handleCustomerChange() {
        const select = document.getElementById('customerSelect');
        const nameInput = document.getElementById('client');
        const emailInput = document.getElementById('customerEmail');
        const phoneInput = document.getElementById('customerPhone');
        if (!select) return;
        if (select.value === 'ADD_NEW') {
            const name = prompt('Enter the name of your new customer:');
            if (!name || !name.trim()) {
                this.renderCustomerSuggestions();
                return;
            }
            const cleanName = name.trim();
            const customers = this.getSavedCustomers();
            const existing = customers.find(c => c.name.toLowerCase() === cleanName.toLowerCase());
            if (existing) {
                localStorage.setItem('p3_active_customer', String(existing.id));
                select.value = String(existing.id);
                if (nameInput) nameInput.value = existing.name;
                if (emailInput) emailInput.value = existing.email || '';
                if (phoneInput) phoneInput.value = existing.phone || '';
                this.renderSelectedCustomerBalance(existing);
                cartManager.updateUI();
                return;
            }
            const email = prompt('Enter the customer email (optional):') || '';
            const phone = prompt('Enter the customer phone number (optional, include country code):') || '';
            const customer = { id: Date.now(), name: cleanName, email: email.trim(), phone: phone.trim(), due: 0, deposit: 0, history: [] };
            customers.push(customer);
            this.setSavedCustomers(customers);
            localStorage.setItem('p3_active_customer', String(customer.id));
            this.renderCustomersList();
            this.renderCustomerSuggestions();
            select.value = String(customer.id);
            if (nameInput) nameInput.value = customer.name;
            if (emailInput) emailInput.value = customer.email;
            if (phoneInput) phoneInput.value = customer.phone;
            this.renderSelectedCustomerBalance(customer);
            cartManager.updateUI();
            return;
        }
        const customer = this.getSavedCustomers().find(c => String(c.id) === select.value);
        if (customer) {
            localStorage.setItem('p3_active_customer', String(customer.id));
            nameInput.value = customer.name;
            emailInput.value = customer.email || '';
            if (phoneInput) phoneInput.value = customer.phone || '';
            this.renderSelectedCustomerBalance(customer);
            cartManager.updateUI();
        } else {
            localStorage.removeItem('p3_active_customer');
            if (nameInput) nameInput.value = '';
            if (emailInput) emailInput.value = '';
            if (phoneInput) phoneInput.value = '';
            this.renderSelectedCustomerBalance();
            cartManager.updateUI();
        }
    }

    async chooseCustomerContact() {
        const contactPicker = navigator.contacts;
        if (!contactPicker || typeof contactPicker.select !== 'function') {
            return alert('Contact picking is not supported in this browser. Enter the customer name, email, and phone number manually.');
        }
        try {
            const contacts = await contactPicker.select(['name', 'tel', 'email'], { multiple: false });
            const contact = contacts && contacts[0];
            if (!contact) return;
            const name = Array.isArray(contact.name) ? contact.name.find(Boolean) : contact.name;
            const phoneNumbers = Array.isArray(contact.tel) ? contact.tel.filter(Boolean) : [];
            const emails = Array.isArray(contact.email) ? contact.email.filter(Boolean) : [];
            if (!phoneNumbers.length && !emails.length) return alert('The selected contact does not have an email address or phone number.');
            let phone = phoneNumbers[0] || '';
            if (phoneNumbers.length > 1) {
                const choices = phoneNumbers.map((number, index) => `${index + 1}. ${number}`).join('\n');
                const selection = prompt(`Choose a phone number for ${name || 'this contact'}:\n${choices}`, '1');
                if (selection === null) return;
                const selectedIndex = Number(selection) - 1;
                if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= phoneNumbers.length) {
                    return alert('Choose a valid phone number from the list.');
                }
                phone = phoneNumbers[selectedIndex];
            }
            if (name) document.getElementById('newCustomerName').value = name;
            document.getElementById('newCustomerPhone').value = phone;
            const emailInput = document.getElementById('newCustomerEmail');
            if (emailInput && emails.length) emailInput.value = emails[0];
        } catch (error) {
            if (error && error.name === 'AbortError') return;
            console.error('Could not select a customer contact.', error);
            alert('Could not access your contacts. Enter the customer details manually.');
        }
    }

    handleCustomerPictureUpload(event) {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        const preview = document.getElementById('newCustomerPicturePreview');
        const addButton = document.getElementById('addCustomerButton');
        const fail = message => {
            this.pendingCustomerPicture = null;
            this.customerPictureProcessing = false;
            event.target.value = '';
            if (preview) {
                preview.removeAttribute('src');
                preview.hidden = true;
            }
            if (addButton) addButton.disabled = false;
            event.target.disabled = false;
            alert(message);
        };
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
            return fail('Choose a JPEG, PNG, or WebP image.');
        }
        if (file.size > 8 * 1024 * 1024) return fail('Choose an image smaller than 8 MB.');

        this.customerPictureProcessing = true;
        this.pendingCustomerPicture = null;
        if (addButton) addButton.disabled = true;
        event.target.disabled = true;
        const reader = new FileReader();
        reader.onerror = () => {
            console.error('Could not read the customer picture.', reader.error);
            fail('Could not read the customer picture. Please try another image.');
        };
        reader.onload = () => {
            const image = new Image();
            image.onerror = () => {
                console.error('Could not open the selected customer picture.');
                fail('Could not open the customer picture. Please try another image.');
            };
            image.onload = () => {
                try {
                    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Image has no dimensions.');
                    const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
                    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
                    const context = canvas.getContext('2d');
                    if (!context) throw new Error('Canvas context is unavailable.');
                    context.fillStyle = '#fff';
                    context.fillRect(0, 0, canvas.width, canvas.height);
                    context.drawImage(image, 0, 0, canvas.width, canvas.height);
                    this.pendingCustomerPicture = canvas.toDataURL('image/jpeg', 0.8);
                    if (preview) {
                        preview.src = this.pendingCustomerPicture;
                        preview.hidden = false;
                    }
                } catch (error) {
                    console.error('Could not process the customer picture.', error);
                    fail('Could not process the customer picture. Please try another image.');
                } finally {
                    this.customerPictureProcessing = false;
                    if (addButton) addButton.disabled = false;
                    event.target.disabled = false;
                }
            };
            image.src = String(reader.result);
        };
        reader.readAsDataURL(file);
    }

    resetCustomerEntryForm() {
        ['newCustomerName', 'newCustomerProfileName', 'newCustomerEmail', 'newCustomerPhone', 'newCustomerPicture'].forEach(id => {
            const input = document.getElementById(id);
            if (input) input.value = '';
        });
        const preview = document.getElementById('newCustomerPicturePreview');
        if (preview) {
            preview.removeAttribute('src');
            preview.hidden = true;
        }
        this.pendingCustomerPicture = null;
    }

    toggleCustomerEntryForm(open) {
        const form = document.getElementById('customerCreateForm');
        const trigger = document.getElementById('showCustomerFormButton');
        if (!form) return;
        const isOpen = typeof open === 'boolean' ? open : form.hidden;
        form.hidden = !isOpen;
        if (trigger) {
            trigger.hidden = isOpen;
            trigger.setAttribute('aria-expanded', String(isOpen));
        }
        if (isOpen) document.getElementById('newCustomerName')?.focus();
    }

    addCustomerManual() {
        if (this.customerPictureProcessing) return alert('Wait for the customer picture to finish processing.');
        const nameInput = document.getElementById('newCustomerName');
        const profileNameInput = document.getElementById('newCustomerProfileName');
        const emailInput = document.getElementById('newCustomerEmail');
        const phoneInput = document.getElementById('newCustomerPhone');
        const name = nameInput?.value.trim() || profileNameInput?.value.trim() || '';
        const email = emailInput?.value.trim() || '';
        const phone = phoneInput?.value.trim() || '';
        if (!name) return alert('Please enter a customer name.');
        if (email && emailInput && !emailInput.checkValidity()) return alert('Please enter a valid customer email address.');

        const customers = this.getSavedCustomers();
        const existing = customers.find(customer => customer.name.toLowerCase() === name.toLowerCase());
        if (existing) {
            if (!email && !phone && !this.pendingCustomerPicture) return alert('This profile identity already exists.');
            if (email) existing.email = email;
            if (phone) existing.phone = phone;
            if (this.pendingCustomerPicture) existing.picture = this.pendingCustomerPicture;
            this.setSavedCustomers(customers);
            this.resetCustomerEntryForm();
            this.renderCustomersList();
            this.renderCustomerSuggestions();
            this.toggleCustomerEntryForm(false);
            return;
        }

        const customer = {
            id: Date.now(),
            name,
            email,
            phone,
            ...(this.pendingCustomerPicture ? { picture: this.pendingCustomerPicture } : {}),
            due: 0,
            deposit: 0,
            history: []
        };
        customers.push(customer);
        this.setSavedCustomers(customers);
        this.resetCustomerEntryForm();
        this.renderCustomersList();
        this.renderCustomerSuggestions();
        this.toggleCustomerEntryForm(false);
    }

    addCustomerFromInput() {
        const nameInput = document.getElementById('client');
        const emailInput = document.getElementById('customerEmail');
        const phoneInput = document.getElementById('customerPhone');
        const name = nameInput.value.trim();
        const email = emailInput.value.trim();
        const phone = phoneInput?.value.trim() || '';
        if (!name) return alert('Please enter a customer name first.');
        if (!email || !emailInput.checkValidity()) return alert('Please enter a valid customer email.');
        const customers = this.getSavedCustomers();
        const existing = customers.find(c => c.name.toLowerCase() === name.toLowerCase());
        if (existing) {
            existing.email = email;
            existing.phone = phone;
        } else customers.push({ id: Date.now(), name, email, phone, due: 0, deposit: 0, history: [] });
        this.setSavedCustomers(customers);
        this.renderCustomerSuggestions();
        const select = document.getElementById('customerSelect');
        if (select) select.value = String((existing || customers[customers.length - 1]).id);
        alert('Customer name, phone, and email saved.');
    }
    
    logCustomerReceipt(customerName, receiptData) {
        if (!customerName || !customerName.trim()) return;
        let customers = this.getSavedCustomers();
        let target = customers.find(c => c.name.toLowerCase() === customerName.trim().toLowerCase());
        
        if (!target) {
            target = { id: Date.now(), name: customerName.trim(), email: document.getElementById('customerEmail')?.value.trim() || '', due: 0, deposit: 0, history: [] };
            customers.push(target);
        }
        
        const billTotal = parseFloat(receiptData.total || 0);
        const totalPaid = parseFloat(receiptData.paid || 0);
        const margin = totalPaid - billTotal;
        
        let dynamicDue = 0;
        let dynamicDeposit = 0;
        
        if (margin < 0) { dynamicDue = Math.abs(margin); }
        else if (margin > 0) { dynamicDeposit = margin; }
        
        target.due = (target.due || 0) + dynamicDue;
        target.deposit = (target.deposit || 0) + dynamicDeposit;
        
        // Automatic Netting Equation balance check
        if (target.deposit > 0 && target.due > 0) {
            if (target.deposit >= target.due) {
                target.deposit -= target.due;
                target.due = 0;
            } else {
                target.due -= target.deposit;
                target.deposit = 0;
            }
        }
        
        target.history.push({
            id: receiptData.id || Date.now(),
            receiptRef: receiptData.receiptRef || `ER-${receiptData.id || Date.now()}`,
            timestamp: receiptData.timestamp || new Date().toLocaleString(),
            store: receiptData.store || "Shop",
            total: billTotal,
            paid: totalPaid,
            items: receiptData.items || []
        });
        
        this.setSavedCustomers(customers);
        this.renderCustomerSuggestions();
        this.renderCustomersList();
    }

    renderCustomersList() {
        this.processCustomerDeletionQueue();
        const views = ['customersListView', 'profileCustomerHistory']
            .map(id => document.getElementById(id))
            .filter(Boolean);
        if (!views.length) return;
        const customers = this.getSavedCustomers();
        const deletedCustomers = this.getDeletedCustomers();
        const paymentMethods = [...new Set(customers.flatMap(customer =>
            (Array.isArray(customer.depositPayments) ? customer.depositPayments : [])
                .map(payment => String(payment.method || '').trim())
                .filter(method => method && !['cash', 'online'].includes(method.toLowerCase()))
        ))].sort((a, b) => a.localeCompare(b));
        const summary = document.getElementById('customerBalanceSummary');
        if (summary) {
            const totalDue = customers.reduce((total, customer) => total + Number(customer.due || 0), 0);
            const totalDeposit = customers.reduce((total, customer) => total + Number(customer.deposit || 0), 0);
            summary.innerHTML = `
                <div class="balance-total" style="color:#dc2626;">Total Due<strong>R ${totalDue.toFixed(2)}</strong></div>
                <div class="balance-total" style="color:#16a34a;">Total Deposits<strong>R ${totalDeposit.toFixed(2)}</strong></div>`;
        }
        
        views.forEach(view => {
        const customerHistoryHtml = customers.length
            ? customers.map(c => {
                let historyHtml = '';
                const history = Array.isArray(c.history) ? c.history.slice() : [];
                const duplicateHistoryIndices = new Set(this.getDuplicateTransactionHistoryIndices(c));
                const legacyPayments = (Array.isArray(c.depositPayments) ? c.depositPayments : [])
                    .filter(payment => !payment.historyId)
                    .map(payment => ({ type: 'payment', amount: payment.amount, method: payment.method, timestamp: payment.timestamp, legacy: true }));
                const entries = history.concat(legacyPayments).map((entry, index) => ({ ...entry, statementIndex: index }))
                    .sort((a, b) => {
                        const first = Date.parse(a.timestamp) || (typeof a.id === 'number' ? a.id : 0);
                        const second = Date.parse(b.timestamp) || (typeof b.id === 'number' ? b.id : 0);
                        return second - first || b.statementIndex - a.statementIndex;
                    });
                if (entries.length) {
                    historyHtml = `
                    <div class="statement-share-controls">
                        <button type="button" class="btn-primary" onclick="customerManager.toggleStatementShare(this)" aria-expanded="false">Share statement</button>
                        <button type="button" class="btn-secondary" onclick="customerManager.downloadCustomerStatement(${c.id})"><i class="fas fa-file-code" aria-hidden="true"></i> Download Statement (HTML)</button>
                        <div class="statement-more-actions">
                            <button type="button" class="statement-more-button" onclick="customerManager.toggleDuplicateTransactionActions(this)" aria-label="More statement actions" title="More actions" aria-expanded="false"><i class="fas fa-ellipsis-v" aria-hidden="true"></i></button>
                            <div class="statement-more-menu" hidden>
                                <button type="button" onclick="customerManager.removeDuplicateTransactions(${c.id}, this)">Remove duplicate transaction history</button>
                            </div>
                        </div>
                        <div class="statement-share-menu" hidden>
                            <p>Anyone with the link can view these transactions. Links do not expire.</p>
                            <button type="button" class="btn-secondary" onclick="customerManager.shareCustomerStatement(${c.id}, this, false)">Share all</button>
                            <button type="button" class="btn-secondary" onclick="customerManager.selectStatementEntries(this)">Select statements</button>
                            <label class="statement-select-all" hidden><input type="checkbox" onchange="customerManager.selectAllStatements(this)"> Select all statements</label>
                            <button type="button" class="btn-primary statement-share-selected" hidden onclick="customerManager.shareCustomerStatement(${c.id}, this, true)">Share selected</button>
                            <div class="statement-share-result" aria-live="polite"></div>
                        </div>
                    </div>
                    <div class="customer-history-table-wrap">
                        <table class="customer-history-table">
                            <thead>
                                <tr style="background:#f8fafc; border-bottom:1px solid #e2e8f0; color:#475569;">
                                    <th style="padding:12px 10px;">Store Name</th>
                                    <th style="padding:12px 10px;">Date Logged</th>
                                    <th style="padding:12px 10px;">Total Received</th>
                                    <th style="padding:12px 10px;">Paid Amount</th>
                                    <th style="padding:12px 10px;">Due Balance</th>
                                    <th style="padding:12px 10px; text-align:center;">Action</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${entries.map(h => {
                                    if (h.type === 'payment') {
                                        const amount = Number(h.amount || h.paid || 0);
                                        const method = h.method ? this.escapeHtml(h.method) : 'Not specified';
                                        const date = h.timestamp ? this.escapeHtml(h.timestamp) : 'Not recorded';
                                        const balance = Number.isFinite(Number(h.remainingDue)) && h.remainingDue !== undefined
                                            ? `Due after payment: R ${Number(h.remainingDue).toFixed(2)}` : '—';
                                        return `<tr><td style="padding:10px;"><label class="statement-select" hidden><input type="checkbox" value="${h.statementIndex}" data-entry="${encodeURIComponent(JSON.stringify(h))}" onchange="customerManager.updateSelectAllStatements(this)" aria-label="Select deposit payment"> Select</label>Deposit payment<br><small>Method: ${method}</small>${h.legacy ? '<br><small>Earlier record</small>' : ''}</td><td style="padding:10px;">${date}</td><td style="padding:10px;">—</td><td style="padding:10px;">R ${amount.toFixed(2)}</td><td style="padding:10px;">${balance}</td><td></td></tr>`;
                                    }
                                    const diff = h.paid - h.total;
                                    let statusCell = '<span style="color:#64748b; font-weight:500;">Balanced</span>';
                                    if (diff < 0) statusCell = `<span style="color:#dc2626; font-weight:bold;">Due: R${Math.abs(diff).toFixed(2)}</span>`;
                                    if (diff > 0) statusCell = `<span style="color:#16a34a; font-weight:bold;">Saved Dep: R${diff.toFixed(2)}</span>`;

                                    const itemsJsonStr = encodeURIComponent(JSON.stringify(h.items));

                                    return `
                                    <tr style="border-bottom:1px solid #f1f5f9; color:#1e293b;">
                                        <td style="padding:10px; font-weight:600; color:var(--dark);"><label class="statement-select" hidden><input type="checkbox" value="${h.statementIndex}" data-entry="${encodeURIComponent(JSON.stringify(h))}" onchange="customerManager.updateSelectAllStatements(this)" aria-label="Select transaction"> Select</label>${this.escapeHtml(h.store || 'Store')}<br><small>Ref: ${this.escapeHtml(h.receiptRef || `ER-${h.id}`)}</small></td>
                                        <td style="padding:10px; white-space:nowrap; color:#64748b;">${this.escapeHtml(h.timestamp || '')}</td>
                                        <td style="padding:10px; font-weight:500;">R ${parseFloat(h.total).toFixed(2)}</td>
                                        <td style="padding:10px; color:#0f766e;">R ${parseFloat(h.paid).toFixed(2)}</td>
                                        <td style="padding:10px;">${statusCell}</td>
                                        <td style="padding:10px; text-align:center;">
                                            <button class="customer-add-btn" style="padding:4px 10px; font-size:12px; margin:0;" onclick="customerManager.viewTextReceipt(decodeURIComponent('${encodeURIComponent(h.store || '')}'), decodeURIComponent('${encodeURIComponent(h.timestamp || '')}'), decodeURIComponent('${encodeURIComponent(c.name || '')}'), ${Number(h.total) || 0}, ${Number(h.paid) || 0}, '${itemsJsonStr}', decodeURIComponent('${encodeURIComponent(h.receiptRef || `ER-${h.id}`)}'))">
                                                <i class="fas fa-file-invoice"></i> Receipt
                                            </button>
                                            ${duplicateHistoryIndices.has(h.statementIndex) ? `<button type="button" class="statement-remove-duplicate" onclick="customerManager.removeDuplicateTransaction(${c.id}, ${h.statementIndex})" aria-label="Remove duplicate transaction and keep original" title="Remove duplicate transaction"><i class="fas fa-pencil-alt" aria-hidden="true"></i></button>` : ''}
                                        </td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>`;
                } else {
                    historyHtml = '<p style="font-size:12.5px; color:#94a3b8; margin-top:10px; padding-left:4px;">No linked transaction logs found yet.</p>';
                }
                const lastDeposit = Array.isArray(c.depositPayments) && c.depositPayments.length > 0
                    ? Number(c.depositPayments[c.depositPayments.length - 1].amount || 0).toFixed(2)
                    : '';

                const requestedAt = Number(c.deletionRequestedAt);
                const deletionPending = Number.isFinite(requestedAt) && requestedAt > 0;
                const deletionDeadline = deletionPending ? requestedAt + 72 * 60 * 60 * 1000 : 0;
                const customerContacts = [c.email, c.phone].filter(Boolean).map(value => this.escapeHtml(value)).join(' · ');

                const customerPicture = typeof c.picture === 'string' && /^data:image\/jpeg;base64,/i.test(c.picture)
                    ? `<img class="customer-summary-photo" src="${this.escapeHtml(c.picture)}" alt="" loading="lazy">`
                    : '<i class="fas fa-user-circle" aria-hidden="true"></i>';

                return `
                <div class="customer-history-card">
                    <div class="customer-summary-row">
                        <button type="button" class="customer-summary-name" aria-expanded="false" aria-controls="${view.id}-customer-details-${c.id}" onclick="customerManager.toggleCustomerDetails(this)">${customerPicture}<b>${this.escapeHtml(c.name)}</b></button>
                        <div class="customer-summary-balances">${Number(c.due || 0) > 0 ? `<span class="customer-balance-due">Due R ${Number(c.due).toFixed(2)}</span>` : Number(c.deposit || 0) > 0 ? `<span class="customer-balance-deposit">Deposit R ${Number(c.deposit).toFixed(2)}</span>` : '<span class="customer-balance-balanced">Balanced</span>'}</div>
                        <div class="customer-history-actions">
                            <button type="button" class="customer-history-load" onclick="customerManager.useCustomer('${c.name.replace(/'/g, "\\'")}')" aria-label="Load ${this.escapeHtml(c.name)} to active workspace" title="Load to active workspace"><i class="fas fa-check-circle" aria-hidden="true"></i><span>Use customer</span></button>
                            ${deletionPending ? `<div class="customer-delete-pending" role="group" aria-label="Customer deletion countdown"><span>Moves to Deleted customers in <strong class="customer-delete-countdown" data-deadline="${deletionDeadline}">${this.formatCustomerDeletionCountdown(deletionDeadline)}</strong></span><button type="button" class="customer-delete-cancel" onclick="customerManager.cancelCustomerDeletion(${c.id})">Cancel</button></div>` : `<button type="button" class="customer-history-delete" onclick="customerManager.deleteCustomer(${c.id})" aria-label="Delete ${this.escapeHtml(c.name)}" title="Schedule deletion"><i class="fas fa-trash" aria-hidden="true"></i><span>Delete</span></button>`}
                        </div>
                    </div>
                    ${customerContacts ? `<div class="customer-contact-summary">${customerContacts}</div>` : ''}
                    <div id="${view.id}-customer-details-${c.id}" class="customer-details hidden">
                    <div class="customer-balance-controls">
                        <div><label for="${view.id}-due-${c.id}">Due amount (calculated)</label><input id="${view.id}-due-${c.id}" type="number" value="${Number(c.due || 0).toFixed(2)}" readonly></div>
                        <div><label for="${view.id}-deposit-${c.id}">Deposit amount</label><input id="${view.id}-deposit-${c.id}" class="customer-deposit-input" type="number" min="0" step="0.01" placeholder="${lastDeposit ? `Last deposit: R ${lastDeposit}` : 'Enter deposit amount'}"></div>
                        <div><label for="${view.id}-deposit-method-${c.id}">Deposit method</label><select id="${view.id}-deposit-method-${c.id}" class="customer-deposit-method" onchange="customerManager.toggleCustomDepositMethod(this)" required><option value="">Choose method</option><option value="cash" ${c.depositMethod === 'cash' ? 'selected' : ''}>Cash</option><option value="online" ${c.depositMethod === 'online' ? 'selected' : ''}>Online</option>${paymentMethods.map(method => `<option value="${this.escapeHtml(method)}" ${c.depositMethod === method ? 'selected' : ''}>${this.escapeHtml(method)}</option>`).join('')}<option value="__custom__">Add custom method...</option></select><div class="customer-custom-method" hidden><label for="${view.id}-custom-method-${c.id}">Custom payment method</label><input id="${view.id}-custom-method-${c.id}" class="customer-custom-method-input" type="text" maxlength="80" placeholder="Enter payment method"></div></div>
                        <button type="button" class="customer-add-btn" onclick="customerManager.updateBalance(${c.id}, this)"><i class="fas fa-save"></i> Save Balance</button>
                    </div>
                    ${historyHtml}
                    </div>
                </div>`;
            }).join('')
            : '<p class="paragraph-small">No registered customers or transaction history found.</p>';
        const deletedCustomersHtml = `<section class="deleted-customers" aria-labelledby="${view.id}-deleted-customers-title">
            <h4 id="${view.id}-deleted-customers-title">Deleted customers (${deletedCustomers.length})</h4>
            ${deletedCustomers.length ? `<div class="deleted-customer-list">${deletedCustomers.map(customer => `<article class="deleted-customer-row"><strong>${this.escapeHtml(customer.name || 'Customer')}</strong><span>${[customer.email, customer.phone].filter(Boolean).map(value => this.escapeHtml(value)).join(' · ') || 'No contact details'}</span><small>Added ${this.escapeHtml(customer.deletedAt ? new Date(customer.deletedAt).toLocaleString() : 'date unavailable')}</small></article>`).join('')}</div>` : '<p class="paragraph-small">No deleted customers.</p>'}
        </section>`;
        view.innerHTML = `${customerHistoryHtml}${deletedCustomersHtml}`;
        });
        this.updateCustomerDeletionCountdowns();
        this.syncCustomerDeletionTimer(customers.some(customer => {
            const requestedAt = Number(customer.deletionRequestedAt);
            return Number.isFinite(requestedAt) && requestedAt > 0;
        }));
    }
    toggleStatementShare(button) {
        const menu = button.parentElement.querySelector('.statement-share-menu');
        menu.hidden = !menu.hidden;
        button.setAttribute('aria-expanded', String(!menu.hidden));
    }
    toggleDuplicateTransactionActions(button) {
        const menu = button.parentElement.querySelector('.statement-more-menu');
        menu.hidden = !menu.hidden;
        button.setAttribute('aria-expanded', String(!menu.hidden));
    }
    removeDuplicateTransaction(id, historyIndex) {
        const customers = this.getSavedCustomers();
        const customer = customers.find(item => String(item.id) === String(id));
        if (!customer) return alert('This customer is no longer available. Refresh the customer list.');
        const duplicateIndices = this.getDuplicateTransactionHistoryIndices(customer);
        if (!duplicateIndices.includes(Number(historyIndex))) {
            return alert('This transaction is no longer a duplicate. Refresh the customer list.');
        }
        if (!confirm(`Remove this duplicate transaction from ${customer.name}'s statement? The original transaction will be kept.`)) return;
        this.removeDuplicateTransactionEntries(customers, customer, [Number(historyIndex)]);
    }
    removeDuplicateTransactions(id, button) {
        const customers = this.getSavedCustomers();
        const customer = customers.find(item => String(item.id) === String(id));
        if (!customer) return alert('This customer is no longer available. Refresh the customer list.');
        const duplicateIndices = this.getDuplicateTransactionHistoryIndices(customer);
        if (!duplicateIndices.length) return alert('No duplicate transaction history was found.');
        if (!confirm(`Remove ${duplicateIndices.length} duplicate transaction${duplicateIndices.length === 1 ? '' : 's'} from ${customer.name}'s statement? Original transactions will be kept.`)) return;
        this.removeDuplicateTransactionEntries(customers, customer, duplicateIndices);
        if (button) button.closest('.statement-more-menu').hidden = true;
    }
    removeDuplicateTransactionEntries(customers, customer, duplicateIndices) {
        const history = Array.isArray(customer.history) ? customer.history : [];
        const removeIndices = new Set(duplicateIndices);
        const removedEntries = history.filter((_, index) => removeIndices.has(index));
        const dueCents = Math.round(Number(customer.due || 0) * 100);
        const depositCents = Math.round(Number(customer.deposit || 0) * 100);
        if (!Number.isSafeInteger(dueCents) || dueCents < 0 || !Number.isSafeInteger(depositCents) || depositCents < 0) {
            return alert('The customer balance is invalid. No transactions were removed.');
        }
        let balanceCents = depositCents - dueCents;
        for (const entry of removedEntries) {
            const totalCents = Math.round(Number(entry.total) * 100);
            const paidCents = Math.round(Number(entry.paid) * 100);
            if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(paidCents)) {
                return alert('A duplicate transaction has invalid amounts. No transactions were removed.');
            }
            balanceCents -= paidCents - totalCents;
            if (!Number.isSafeInteger(balanceCents)) {
                return alert('The adjusted customer balance is invalid. No transactions were removed.');
            }
        }

        const snapshots = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
        if (!Array.isArray(snapshots)) return alert('Saved receipt history is invalid. No transactions were removed.');
        const customerName = String(customer.name || '').trim().toLowerCase();
        const remainingSnapshots = snapshots.filter(snapshot => !removedEntries.some(entry => {
            if (!snapshot || String(snapshot.client || '').trim().toLowerCase() !== customerName) return false;
            if (entry.receiptRef && snapshot.receiptRef) {
                return String(entry.receiptRef) === String(snapshot.receiptRef);
            }
            return entry.id != null && snapshot.id != null && String(entry.id) === String(snapshot.id);
        }));

        customer.history = history.filter((_, index) => !removeIndices.has(index));
        customer.due = Math.max(0, -balanceCents) / 100;
        customer.deposit = Math.max(0, balanceCents) / 100;
        localStorage.setItem('p3_pos_snapshots', JSON.stringify(remainingSnapshots));
        this.setSavedCustomers(customers);
        this.renderCustomersList();
        this.renderCustomerSuggestions();
        this.renderSelectedCustomerBalance(customer);
        if (typeof renderSavedReceipts === 'function') renderSavedReceipts();
        if (typeof renderDownloadedReceipts === 'function') renderDownloadedReceipts();
        alert(`Removed ${removedEntries.length} duplicate transaction${removedEntries.length === 1 ? '' : 's'}. The original transaction was kept.`);
    }
    selectStatementEntries(button) {
        const details = button.closest('.customer-details');
        details.querySelectorAll('.statement-select').forEach(label => { label.hidden = false; });
        details.querySelector('.statement-share-selected').hidden = false;
        details.querySelector('.statement-select-all').hidden = false;
        button.hidden = true;
    }
    selectAllStatements(input) {
        input.closest('.customer-details').querySelectorAll('.statement-select input').forEach(item => { item.checked = input.checked; });
        input.indeterminate = false;
    }
    updateSelectAllStatements(input) {
        const details = input.closest('.customer-details');
        const items = Array.from(details.querySelectorAll('.statement-select input'));
        const selected = items.filter(item => item.checked).length;
        const all = details.querySelector('.statement-select-all input');
        all.checked = selected === items.length && selected > 0;
        all.indeterminate = selected > 0 && selected < items.length;
    }
    async shareCustomerStatement(id, button, selectedOnly) {
        const details = button.closest('.customer-details');
        const result = details.querySelector('.statement-share-result');
        const customer = this.getSavedCustomers().find(item => item.id === id);
        if (!customer) { result.textContent = 'This customer is no longer available.'; return; }
        const history = Array.isArray(customer.history) ? customer.history.slice() : [];
        const legacy = (Array.isArray(customer.depositPayments) ? customer.depositPayments : [])
            .filter(payment => !payment.historyId)
            .map(payment => ({ type: 'payment', amount: payment.amount, method: payment.method, timestamp: payment.timestamp, legacy: true }));
        const entries = history.concat(legacy);
        const selectedInputs = selectedOnly ? Array.from(details.querySelectorAll('.statement-select input:checked')) : [];
        const selected = selectedOnly ? selectedInputs.map(input => Number(input.value)) : entries.map((_, index) => index);
        if (!selected.length) { result.textContent = 'Select at least one statement to share.'; return; }
        if (selectedInputs.some(input => !entries[Number(input.value)] || input.dataset.entry !== encodeURIComponent(JSON.stringify({ ...entries[Number(input.value)], statementIndex: Number(input.value) })))) {
            result.textContent = 'The statements changed. Reopen this customer and select them again.';
            return;
        }
        const payload = {
            v: 1, customer: String(customer.name || ''), createdAt: new Date().toISOString(),
            entries: selected.map(index => entries[index]).filter(Boolean).map(entry => ({
                type: entry.type === 'payment' ? 'payment' : 'transaction',
                timestamp: String(entry.timestamp || ''), store: String(entry.store || ''),
                reference: String(entry.receiptRef || (entry.id ? `ER-${entry.id}` : '')),
                total: Number(entry.total) || 0, paid: Number(entry.paid) || 0,
                amount: Number(entry.amount || entry.paid) || 0, method: String(entry.method || ''),
                remainingDue: entry.remainingDue == null ? null : Number(entry.remainingDue),
                items: (Array.isArray(entry.items) ? entry.items : []).map(item => ({ name: String(item.name || 'Item'), qty: Number(item.qty) || 0, price: Number(item.price) || 0 }))
            })).sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))
        };
        if (payload.entries.length !== selected.length) { result.textContent = 'The statements changed. Reopen this customer and select them again.'; return; }
        button.disabled = true;
        result.textContent = 'Creating statement link...';
        try {
            if (typeof window.easyReceiptPublishStatement !== 'function') throw new Error('Statement sharing is unavailable. Check your connection and try again.');
            const link = await window.easyReceiptPublishStatement(payload);
            result.replaceChildren();
            const label = document.createElement('label');
            label.textContent = 'Statement link (anyone with this link can view it):';
            const input = document.createElement('input');
            input.type = 'text'; input.readOnly = true; input.value = link;
            input.setAttribute('aria-label', 'Statement link');
            const copy = document.createElement('button');
            copy.type = 'button'; copy.className = 'btn-secondary'; copy.textContent = 'Copy link';
            copy.onclick = async () => {
                try { await navigator.clipboard.writeText(link); copy.textContent = 'Copied'; }
                catch (error) { console.error('Could not copy statement link.', error); input.select(); copy.textContent = 'Copy the selected link manually'; }
            };
            label.appendChild(input);
            result.append(label, copy);
        } catch (error) {
            console.error('Could not share customer statement.', error);
            result.textContent = `Could not create statement link: ${error.message}`;
            const localCopyButton = document.createElement('button');
            localCopyButton.type = 'button';
            localCopyButton.className = 'btn-secondary';
            localCopyButton.textContent = 'Share local copy';
            localCopyButton.onclick = () => this.shareLocalStatement(payload, localCopyButton, result);
            result.append(localCopyButton);
        } finally { button.disabled = false; }
    }
    createLocalStatementHtml(payload) {
        const escape = value => this.escapeHtml(value);
        const money = value => `R ${(Number(value) || 0).toFixed(2)}`;
        const entries = payload.entries.map(entry => {
            const title = entry.type === 'payment' ? 'Payment' : (entry.store || 'Transaction');
            const details = [
                `<p>Date: ${escape(entry.timestamp || 'Not recorded')}</p>`,
                entry.type === 'payment'
                    ? `<p>Payment: ${money(entry.amount)} | Method: ${escape(entry.method || 'Not specified')}</p>${entry.remainingDue == null ? '' : `<p>Due after payment: ${money(entry.remainingDue)}</p>`}`
                    : `${entry.reference ? `<p>Reference: ${escape(entry.reference)}</p>` : ''}<p>Total: ${money(entry.total)} | Paid: ${money(entry.paid)}</p>${(Array.isArray(entry.items) ? entry.items : []).map(item => `<p>${escape(item.name || 'Item')} × ${Number(item.qty) || 0} @ ${money(item.price)}</p>`).join('')}`
            ].join('');
            return `<section class="entry"><h2>${escape(title)}</h2>${details}</section>`;
        }).join('');
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Customer statement</title>
    <style>
        * { box-sizing: border-box; }
        body { margin: 0; padding: 20px; font-family: system-ui, sans-serif; background: #f1f5f9; color: #0f172a; }
        main { max-width: 860px; margin: auto; background: white; padding: 24px; border-radius: 12px; }
        .entry { border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; margin: 12px 0; }
        .entry p { margin: 5px 0; }
        button { border: 0; border-radius: 8px; background: #f97316; color: white; padding: 10px 16px; font-weight: bold; cursor: pointer; }
        @media print { button { display: none; } body { padding: 0; background: white; } }
    </style>
</head>
<body>
    <main>
        <h1>Customer statement</h1>
        <p>Customer: ${escape(payload.customer)}</p>
        <p>Shared: ${escape(payload.createdAt || '')}</p>
        ${entries}
        <button type="button" onclick="window.print()">Print statement</button>
    </main>
</body>
</html>`;
    }
    async shareLocalStatement(payload, button, result) {
        button.disabled = true;
        try {
            const html = this.createLocalStatementHtml(payload);
            const name = String(payload.customer || 'customer').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'customer';
            const filename = `${name}-statement.html`;
            if (typeof File === 'function' && typeof navigator.share === 'function') {
                const file = new File([html], filename, { type: 'text/html' });
                if (!navigator.canShare || navigator.canShare({ files: [file] })) {
                    try {
                        await navigator.share({ title: 'Customer statement', files: [file] });
                        result.textContent = 'Local statement shared as a file.';
                        return;
                    } catch (error) {
                        if (error.name === 'AbortError') {
                            result.textContent = 'Local sharing cancelled.';
                            return;
                        }
                        console.error('Could not share the local statement file.', error);
                    }
                }
            }
            const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
            result.textContent = 'Local statement downloaded. Share the downloaded HTML file with the recipient.';
        } catch (error) {
            console.error('Could not create a local statement copy.', error);
            result.textContent = `Could not create a local statement copy: ${error.message}`;
        } finally {
            button.disabled = false;
        }
    }
    updateBalance(id, button) {
        const customers = this.getSavedCustomers();
        const customer = customers.find(item => item.id === id);
        if (!customer) return alert('This customer is no longer available. Refresh the customer list.');
        const controls = button.closest('.customer-balance-controls');
        const depositInput = controls.querySelector('.customer-deposit-input');
        const deposit = Number(depositInput.value);
        const selectedMethod = controls.querySelector('.customer-deposit-method').value;
        const depositMethod = selectedMethod === '__custom__' ? controls.querySelector('.customer-custom-method-input').value.trim() : selectedMethod;
        if (!depositInput.value.trim() || !Number.isFinite(deposit) || deposit <= 0 || !Number.isSafeInteger(Math.round(deposit * 100)) || Math.abs(deposit * 100 - Math.round(deposit * 100)) > 1e-7) return alert('Enter a valid deposit amount greater than zero with at most two decimal places.');
        if (!depositMethod || depositMethod === '__custom__') return alert('Choose a payment method or enter a custom method before saving the deposit.');
        const dueCents = Math.round(Number(customer.due || 0) * 100);
        const creditCents = Math.round(Number(customer.deposit || 0) * 100);
        const paymentCents = Math.round(deposit * 100);
        if (!Number.isSafeInteger(dueCents) || dueCents < 0 || !Number.isSafeInteger(creditCents) || creditCents < 0 || !Number.isSafeInteger(creditCents + paymentCents)) return alert('The customer balance is invalid or too large. Check the account before saving.');
        const appliedCents = Math.min(dueCents, paymentCents);
        customer.due = (dueCents - appliedCents) / 100;
        customer.deposit = (creditCents + paymentCents - appliedCents) / 100;
        customer.depositMethod = depositMethod;
        const timestamp = new Date().toISOString();
        const paymentId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        customer.history = Array.isArray(customer.history) ? customer.history : [];
        customer.history.push({ id: paymentId, type: 'payment', timestamp, store: 'Deposit payment', amount: deposit, paid: deposit, total: deposit, items: [], method: depositMethod, remainingDue: customer.due });
        customer.depositPayments = Array.isArray(customer.depositPayments) ? customer.depositPayments : [];
        customer.depositPayments.push({ amount: deposit, method: depositMethod, timestamp, historyId: paymentId });
        const viewId = button.closest('#customersListView, #profileCustomerHistory').id;
        this.setSavedCustomers(customers);
        this.renderCustomersList();
        this.renderSelectedCustomerBalance();
        const details = document.getElementById(`${viewId}-customer-details-${id}`);
        const nameButton = details?.closest('.customer-history-card')?.querySelector('.customer-summary-name');
        if (nameButton) this.toggleCustomerDetails(nameButton);
        alert('Deposit payment saved.');
    }
    toggleCustomDepositMethod(select) {
        const custom = select.closest('.customer-balance-controls').querySelector('.customer-custom-method');
        custom.hidden = select.value !== '__custom__';
        if (!custom.hidden) custom.querySelector('input').focus();
    }
    toggleProfileCustomerHistory(button) {
        const list = document.getElementById('profileCustomerHistoryScreen');
        list.hidden = !list.hidden;
        button.setAttribute('aria-expanded', String(!list.hidden));
        if (!list.hidden) {
            list.scrollTop = 0;
            list.querySelector?.('.profile-customer-screen-close')?.focus?.();
        } else {
            document.querySelector?.('.account-customer-toggle')?.focus?.();
        }
    }
    toggleCustomerDetails(button) {
        const details = document.getElementById(button.getAttribute('aria-controls'));
        if (!details) return;
        details.classList.toggle('hidden');
        button.setAttribute('aria-expanded', String(!details.classList.contains('hidden')));
    }
    useCustomer(name) { 
        const clientInput = document.getElementById('client');
        if(clientInput) {
            clientInput.value = name; 
            if(window.cartManager) window.cartManager.updateUI(); 
        }
        closeViewsModal();
        if (document.getElementById('authModal').style.display === 'flex') authManager.closeAuthModal();
    }
    
    deleteCustomer(id) {
        const customers = this.getSavedCustomers();
        const customer = customers.find(item => String(item.id) === String(id));
        if (!customer) return alert('This customer is no longer available.');
        if (Number(customer.deletionRequestedAt) > 0) return alert('This customer already has a deletion countdown. Cancel it to keep the account.');
        if (!confirm(`Keep ${customer.name} active for 72 hours, then move it to Deleted customers? You can cancel before the countdown ends.`)) return;
        customer.deletionRequestedAt = Date.now();
        this.setSavedCustomers(customers);
        this.renderCustomersList();
        this.renderCustomerSuggestions();
        alert(`${customer.name} is scheduled to move to Deleted customers in 72 hours. You can cancel the countdown anytime.`);
    }

    cancelCustomerDeletion(id) {
        this.processCustomerDeletionQueue();
        const customers = this.getSavedCustomers();
        const customer = customers.find(item => String(item.id) === String(id));
        if (!customer || !(Number(customer.deletionRequestedAt) > 0)) return alert('This customer has no pending deletion.');
        delete customer.deletionRequestedAt;
        this.setSavedCustomers(customers);
        this.renderCustomersList();
        this.renderCustomerSuggestions();
        alert(`Deletion canceled for ${customer.name}.`);
    }

    downloadCustomerStatement(id) {
        const customer = this.getSavedCustomers().find(item => String(item.id) === String(id));
        if (!customer) return alert('This customer is no longer available. Refresh the customer list.');
        const history = Array.isArray(customer.history) ? customer.history.slice() : [];
        const legacyPayments = (Array.isArray(customer.depositPayments) ? customer.depositPayments : [])
            .filter(payment => !payment.historyId)
            .map(payment => ({ type: 'payment', amount: payment.amount, method: payment.method, timestamp: payment.timestamp, legacy: true }));
        const entries = history.concat(legacyPayments)
            .sort((first, second) => (Date.parse(second.timestamp) || 0) - (Date.parse(first.timestamp) || 0));
        if (!entries.length) return alert('There is no transaction history to download.');

        const escape = value => this.escapeHtml(value == null ? '' : value);
        const rows = entries.map(entry => {
            if (entry.type === 'payment') {
                const amount = Number(entry.amount || entry.paid || 0);
                const remainingDue = entry.remainingDue == null ? null : Number(entry.remainingDue);
                return `<tr>
                    <td>${escape(entry.timestamp || 'Not recorded')}</td>
                    <td>Deposit payment${entry.legacy ? ' (earlier record)' : ''}<small>${escape(entry.method || 'Not specified')}</small></td>
                    <td>—</td>
                    <td>R ${amount.toFixed(2)}</td>
                    <td>${remainingDue == null ? '—' : `R ${remainingDue.toFixed(2)}`}</td>
                </tr>`;
            }
            const total = Number(entry.total) || 0;
            const paid = Number(entry.paid) || 0;
            const due = entry.remainingDue == null ? Math.max(0, total - paid) : Number(entry.remainingDue) || 0;
            const items = (Array.isArray(entry.items) ? entry.items : []).map(item =>
                `<li>${escape(item.name || 'Item')} × ${Number(item.qty) || 0} — R ${((Number(item.price) || 0) * (Number(item.qty) || 0)).toFixed(2)}</li>`
            ).join('');
            return `<tr>
                <td>${escape(entry.timestamp || 'Not recorded')}</td>
                <td>Sale<small>${escape(entry.store || 'Store')}${entry.receiptRef || entry.id ? ` · Ref ${escape(entry.receiptRef || `ER-${entry.id}`)}` : ''}<ul>${items || '<li>No item details</li>'}</ul></small></td>
                <td>R ${total.toFixed(2)}</td>
                <td>R ${paid.toFixed(2)}</td>
                <td>R ${due.toFixed(2)}</td>
            </tr>`;
        });

        const reportTitle = `${escape(customer.name || 'Customer')} — Transaction statement`;
        const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${reportTitle}</title>
<style>
    *{box-sizing:border-box}body{margin:0;padding:24px;background:#f1f5f9;color:#172033;font:14px/1.5 Arial,sans-serif}
    main{max-width:1000px;margin:auto;padding:28px;background:#fff;border:1px solid #e2e8f0;border-radius:12px}
    h1{margin:0 0 4px;font-size:24px}p{margin:0 0 20px;color:#64748b}
    .table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:680px}
    th,td{padding:12px;text-align:left;vertical-align:top;border-bottom:1px solid #e2e8f0}
    th{background:#f8fafc;color:#334155;white-space:nowrap}td small{display:block;margin-top:4px;color:#64748b}
    ul{margin:6px 0 0;padding-left:18px}li{margin:2px 0}
    @media(max-width:600px){body{padding:0}main{padding:18px 12px;border:0;border-radius:0}h1{font-size:20px}}
    @media print{body{padding:0;background:#fff}main{max-width:none;padding:0;border:0}th{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
</style>
</head>
<body>
<main>
    <h1>${reportTitle}</h1>
    <p>Transaction history and deposit payments · Generated ${escape(new Date().toLocaleString())}</p>
    <div class="table-wrap">
        <table>
            <thead><tr><th>Date</th><th>Type and details</th><th>Total</th><th>Paid / payment</th><th>Due after entry</th></tr></thead>
            <tbody>${rows.join('')}</tbody>
        </table>
    </div>
</main>
</body>
</html>`;
        const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
        const link = document.createElement('a');
        const filename = String(customer.name || 'customer').trim().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'customer';
        link.href = blobUrl;
        link.download = `${filename}-transaction-statement.html`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    }

    async viewTextReceipt(store, date, client, total, paid, itemsUrlEncoded, receiptRef = `ER-${Date.now()}`) {
        const items = JSON.parse(decodeURIComponent(itemsUrlEncoded));
        const receiptPayload = {
            v: 1,
            id: receiptRef,
            createdAt: Number.isNaN(Date.parse(date)) ? new Date().toISOString() : new Date(date).toISOString(),
            store,
            customer: client,
            items,
            subtotal: Number(total) || 0,
            discount: 0,
            tax: 0,
            total: Number(total) || 0,
            paid: Number(paid) || 0,
            change: (Number(paid) || 0) - (Number(total) || 0)
        };
        const hasShortReference = /^\d{8}-\d{3,}$/.test(String(receiptRef));
        let receiptLink = window.createReceiptShareLink(receiptPayload, hasShortReference);
        const safeMoney = value => (Number(value) || 0).toFixed(2);
        const rowsHtml = items.map(item => `
            <div class="text-receipt-line">
                <span>${this.escapeHtml(item.name || 'Item')} <small>× ${Number(item.qty) || 0}</small></span>
                <strong>R ${safeMoney((Number(item.price) || 0) * (Number(item.qty) || 0))}</strong>
            </div>
        `).join('');
        const previousFocus = document.activeElement;
        const container = document.createElement('div');
        container.id = 'tempTextReceiptModal';
        container.className = 'modal text-receipt-modal';
        container.style.display = 'flex';
        container.setAttribute('role', 'presentation');
        container.tabIndex = -1;
        container.innerHTML = `
            <section class="text-receipt-dialog" role="dialog" aria-modal="true" aria-labelledby="text-receipt-title">
                <header class="text-receipt-header">
                    <div>
                        <p class="text-receipt-eyebrow">RECEIPT SNAPSHOT</p>
                        <h2 id="text-receipt-title">${this.escapeHtml(store || 'Store')}</h2>
                        <p>${this.escapeHtml(date || 'Date not recorded')} · Ref ${this.escapeHtml(receiptRef)}</p>
                    </div>
                    <button type="button" class="text-receipt-close close-modal" aria-label="Close receipt"><i class="fas fa-times" aria-hidden="true"></i></button>
                </header>
                <div class="text-receipt-scroll" id="text-receipt-content">
                    <div class="text-receipt-customer"><span>Customer</span><strong>${this.escapeHtml(client || 'Guest')}</strong></div>
                    <div class="text-receipt-lines">${rowsHtml || '<p class="paragraph-small">No item details available.</p>'}</div>
                    <div class="text-receipt-totals">
                        <p><span>Total bill</span><strong>R ${safeMoney(total)}</strong></p>
                        <p><span>Amount paid</span><strong>R ${safeMoney(paid)}</strong></p>
                        <p><span>${Number(paid) >= Number(total) ? 'Change / deposit' : 'Amount due'}</span><strong>R ${safeMoney(Math.abs((Number(paid) || 0) - (Number(total) || 0)))}</strong></p>
                    </div>
                    <div id="text-receipt-qr" class="text-receipt-qr" aria-live="polite"></div>
                    <p class="text-receipt-qr-caption">Scan to view this receipt</p>
                </div>
                <footer class="text-receipt-footer">
                    <div class="text-receipt-link-row">
                        <input type="url" id="text-receipt-link" aria-label="Shareable receipt link" readonly>
                        <button type="button" class="btn-secondary text-receipt-copy"><i class="fas fa-link" aria-hidden="true"></i> Copy link</button>
                    </div>
                    <div class="text-receipt-actions">
                        <button type="button" class="btn-primary text-receipt-share"><i class="fas fa-share-alt" aria-hidden="true"></i> Share</button>
                        <button type="button" class="btn-primary text-receipt-download"><i class="fas fa-file-pdf" aria-hidden="true"></i> Download PDF</button>
                        <button type="button" class="btn-secondary text-receipt-close-action">Close</button>
                    </div>
                    <p class="text-receipt-status" aria-live="polite"></p>
                </footer>
            </div>
        `;
        const existingReceipt = document.getElementById('tempTextReceiptModal');
        if (existingReceipt) {
            if (typeof window.closeTextReceipt === 'function') window.closeTextReceipt();
            else existingReceipt.remove();
        }
        document.body.appendChild(container);
        const shareLinkInput = container.querySelector('#text-receipt-link');
        const status = container.querySelector('.text-receipt-status');
        const qrContainer = container.querySelector('#text-receipt-qr');
        const close = () => {
            document.removeEventListener('keydown', handleKeydown);
            container.remove();
            if (window.closeTextReceipt === close) delete window.closeTextReceipt;
            previousFocus?.focus?.();
        };
        const handleKeydown = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                close();
            }
        };
        window.closeTextReceipt = close;
        container.querySelectorAll('.text-receipt-close, .text-receipt-close-action').forEach(button => button.addEventListener('click', close));
        container.addEventListener('click', event => {
            if (event.target === container) close();
        });
        document.addEventListener('keydown', handleKeydown);
        container.querySelector('.text-receipt-copy').addEventListener('click', async () => {
            const link = receiptLink || window.createReceiptShareLink(receiptPayload, true);
            shareLinkInput.value = link;
            try {
                await navigator.clipboard.writeText(link);
                status.textContent = 'Receipt link copied.';
            } catch (error) {
                console.error('Could not copy the saved receipt link.', error);
                shareLinkInput.focus();
                shareLinkInput.select();
                status.textContent = 'Clipboard unavailable. The link is selected so you can copy it.';
            }
        });
        container.querySelector('.text-receipt-share').addEventListener('click', async () => {
            const link = receiptLink || window.createReceiptShareLink(receiptPayload, true);
            shareLinkInput.value = link;
            try {
                if (typeof navigator.share !== 'function') {
                    await navigator.clipboard.writeText(link);
                    status.textContent = 'Sharing is unavailable here; receipt link copied instead.';
                    return;
                }
                await navigator.share({ title: `Receipt ${receiptRef}`, text: `${store} receipt for ${client}`, url: link });
                status.textContent = 'Receipt shared.';
            } catch (error) {
                if (error.name === 'AbortError') return;
                console.error('Could not share the saved receipt.', error);
                shareLinkInput.focus();
                shareLinkInput.select();
                status.textContent = 'Could not open sharing. Copy the selected receipt link instead.';
            }
        });
        container.querySelector('.text-receipt-download').addEventListener('click', () => this.downloadTextReceiptPdf(receiptPayload, status));
        container.querySelector('.text-receipt-close').focus();
        shareLinkInput.value = receiptLink;
        if (hasShortReference) {
            qrContainer.textContent = 'Preparing short receipt link...';
            try {
                if (typeof window.easyReceiptPublishReceipt !== 'function') {
                    throw new Error('The receipt sharing service is unavailable.');
                }
                await window.easyReceiptPublishReceipt(receiptPayload, true);
                receiptLink = window.createReceiptShareLink(receiptPayload);
                shareLinkInput.value = receiptLink;
                const qr = new QRious({ element: document.createElement('canvas'), value: receiptLink, size: 200, level: 'L', padding: 12 });
                qrContainer.replaceChildren(qr.canvas);
            } catch (error) {
                console.error('Could not publish the saved customer receipt link.', error);
                qrContainer.textContent = 'Short link unavailable. The receipt link below is still shareable.';
                status.textContent = 'Could not create a short link. The shareable receipt link is ready below.';
            }
            return;
        }
        try {
            const qr = new QRious({ element: document.createElement('canvas'), value: receiptLink, size: 200, level: 'L', padding: 12 });
            qrContainer.appendChild(qr.canvas);
        } catch (error) {
            console.error('Could not generate the saved receipt QR code.', error);
            qrContainer.textContent = 'QR code unavailable. Share the receipt link instead.';
        }
    }
    downloadTextReceiptPdf(receiptPayload, status) {
        if (!window.jspdf?.jsPDF) {
            status.textContent = 'PDF download is unavailable because the PDF service did not load.';
            return;
        }
        try {
            const { jsPDF } = window.jspdf;
            const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
            const pageWidth = pdf.internal.pageSize.getWidth();
            const pageHeight = pdf.internal.pageSize.getHeight();
            const margin = 16;
            const contentWidth = pageWidth - margin * 2;
            let y = 20;
            const ensureSpace = height => {
                if (y + height > pageHeight - margin) {
                    pdf.addPage();
                    y = margin;
                }
            };
            const addWrapped = (text, x, maxWidth, lineHeight = 5) => {
                const lines = pdf.splitTextToSize(String(text || ''), maxWidth);
                ensureSpace(lines.length * lineHeight);
                pdf.text(lines, x, y);
                y += lines.length * lineHeight;
            };
            const date = receiptPayload.createdAt ? new Date(receiptPayload.createdAt).toLocaleString() : 'Not recorded';
            pdf.setFont('helvetica', 'bold');
            pdf.setFontSize(18);
            addWrapped(receiptPayload.store || 'Receipt', margin, contentWidth, 8);
            pdf.setFont('helvetica', 'normal');
            pdf.setFontSize(10);
            addWrapped(`Receipt reference: ${receiptPayload.id}`, margin, contentWidth);
            addWrapped(`Date: ${date}`, margin, contentWidth);
            addWrapped(`Customer: ${receiptPayload.customer || 'Guest'}`, margin, contentWidth);
            y += 3;
            pdf.setDrawColor(203, 213, 225);
            pdf.line(margin, y, pageWidth - margin, y);
            y += 7;
            pdf.setFont('helvetica', 'bold');
            addWrapped('Items', margin, contentWidth);
            pdf.setFont('helvetica', 'normal');
            (Array.isArray(receiptPayload.items) ? receiptPayload.items : []).forEach(item => {
                const qty = Number(item.qty) || 0;
                const amount = (Number(item.price) || 0) * qty;
                const lines = pdf.splitTextToSize(`${item.name || 'Item'} x${qty}`, contentWidth - 36);
                const lineHeight = 5;
                ensureSpace(lines.length * lineHeight + 3);
                pdf.text(lines, margin, y);
                pdf.text(`R ${amount.toFixed(2)}`, pageWidth - margin, y, { align: 'right' });
                y += lines.length * lineHeight + 3;
            });
            y += 2;
            ensureSpace(28);
            pdf.line(margin, y, pageWidth - margin, y);
            y += 7;
            pdf.setFont('helvetica', 'bold');
            pdf.text(`Total: R ${(Number(receiptPayload.total) || 0).toFixed(2)}`, pageWidth - margin, y, { align: 'right' });
            y += 6;
            pdf.setFont('helvetica', 'normal');
            pdf.text(`Paid: R ${(Number(receiptPayload.paid) || 0).toFixed(2)}`, pageWidth - margin, y, { align: 'right' });
            y += 6;
            const balanceLabel = Number(receiptPayload.change) >= 0 ? 'Change / deposit' : 'Amount due';
            pdf.text(`${balanceLabel}: R ${Math.abs(Number(receiptPayload.change) || 0).toFixed(2)}`, pageWidth - margin, y, { align: 'right' });
            const safeId = String(receiptPayload.id || 'receipt').replace(/[^a-z0-9_-]+/gi, '-');
            pdf.save(`receipt-${safeId}.pdf`);
            status.textContent = 'Receipt PDF downloaded.';
        } catch (error) {
            console.error('Could not download the saved receipt PDF.', error);
            status.textContent = `PDF download failed: ${error.message}`;
        }
    }
}



// ─── 4. AUTOMATIC STOCK PRICE AUTOFILL DICTIONARY INDEX ──────────────────────
function formatItemName(name) {
    const cleanName = String(name || '').trim();
    return cleanName ? cleanName.charAt(0).toUpperCase() + cleanName.slice(1) : '';
}

function prioritizeProductSuggestions(suggestions, query = '') {
    const normalizedQuery = String(query || '').trim().toLowerCase();
    return [...suggestions].sort((first, second) => {
        const firstName = String(first.name ?? first.originalName ?? '');
        const secondName = String(second.name ?? second.originalName ?? '');
        const firstPriority = normalizedQuery && firstName.toLowerCase().startsWith(normalizedQuery) ? 0 : 1;
        const secondPriority = normalizedQuery && secondName.toLowerCase().startsWith(normalizedQuery) ? 0 : 1;
        return firstPriority - secondPriority || firstName.localeCompare(secondName);
    });
}

class InventoryPriceManager {
    constructor() { this.pendingApprovals = []; this.priceManagementEditing = false; this.priceManagementSnapshot = ''; }
    getAutoPrices() {
        const stored = JSON.parse(localStorage.getItem('p3_auto_prices') || '{}');
        const prices = Object.fromEntries(Object.entries(stored).filter(([, item]) => item && item.originalName));
        if (Object.keys(prices).length !== Object.keys(stored).length) localStorage.setItem('p3_auto_prices', JSON.stringify(prices));
        return prices;
    }
    saveAutoPrices(pricesObj) {
        localStorage.setItem('p3_auto_prices', JSON.stringify(pricesObj));
        this.renderProductSuggestions();
        this.renderStockFormSuggestions();
        this.renderPriceManagementTable();
    }

    renderProductSuggestions(query = '') {
        const datalist = document.getElementById('managedProductSuggestions');
        if (!datalist) return;
        datalist.innerHTML = prioritizeProductSuggestions(this.getProductSuggestions(), query)
            .map(item => `<option value="${this.escapeAttribute(item.name)}">${item.price > 0 ? `R ${item.price.toFixed(2)}` : 'Price not set'}</option>`)
            .join('');
    }

    getProductSuggestions() {
        const suggestions = new Map();
        Object.values(this.getAutoPrices()).forEach(item => {
            const name = String(item.originalName || '').trim();
            if (name) suggestions.set(name.toLowerCase(), { name, price: Math.max(0, Number(item.price) || 0) });
        });
        if (typeof stockManager !== 'undefined') {
            stockManager.getStoredStock().forEach(item => {
                const name = String(item.name || '').trim();
                if (!name) return;
                const key = name.toLowerCase();
                const saved = suggestions.get(key);
                const price = Math.max(0, Number(item.sellPrice) || 0);
                if (!saved) suggestions.set(key, { name, price });
                else if (!saved.price && price) saved.price = price;
            });
        }
        return [...suggestions.values()].sort((first, second) => first.name.localeCompare(second.name));
    }

    renderStockFormSuggestions(query = document.getElementById('stockNameInput')?.value || '') {
        const nameList = document.getElementById('stockItemNameSuggestions');
        const costList = document.getElementById('stockCostPriceSuggestions');
        const sellList = document.getElementById('stockSellPriceSuggestions');
        if (!nameList || typeof stockManager === 'undefined') return;
        const savedBarcodedNames = new Set(stockManager.getStoredStock()
            .filter(item => String(item.barcode || '').trim())
            .map(item => String(item.name || '').trim().toLowerCase()));
        const stockSuggestions = Object.values(this.getAutoPrices())
            .filter(item => item.originalName && !savedBarcodedNames.has(item.originalName.trim().toLowerCase()))
        const suggestions = prioritizeProductSuggestions(stockSuggestions, query);
        nameList.innerHTML = suggestions
            .map(item => `<option value="${this.escapeAttribute(item.originalName)}">${Number(item.price) > 0 ? `Sell R ${Number(item.price).toFixed(2)}` : 'Price not set'}</option>`)
            .join('');
        const prices = [...new Set(suggestions.flatMap(item => [Number(item.costPrice), Number(item.price)].filter(price => price > 0)))]
            .sort((first, second) => first - second);
        const priceOptions = prices.map(price => `<option value="${price.toFixed(2)}"></option>`).join('');
        if (costList) costList.innerHTML = priceOptions;
        if (sellList) sellList.innerHTML = priceOptions;
    }

    escapeAttribute(value) {
        return String(value || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    lookupPrice(itemName) {
        const lookup = itemName.trim().toLowerCase();
        return this.getAutoPrices()[lookup] || null;
    }
    registerOrderingItem(itemName, price, costPrice = 0) {
        const cleanName = itemName.trim();
        const validPrice = Number(price);
        const validCostPrice = Number(costPrice);
        if (!cleanName) return;
        const prices = this.getAutoPrices();
        const key = cleanName.toLowerCase();
        const savedPrice = Number.isFinite(validPrice) && validPrice > 0 ? validPrice : 0;
        const savedCostPrice = Number.isFinite(validCostPrice) && validCostPrice > 0 ? validCostPrice : 0;
        if (!prices[key]) {
            prices[key] = { originalName: formatItemName(cleanName), price: savedPrice, costPrice: savedCostPrice };
            this.saveAutoPrices(prices);
        } else if ((savedPrice > 0 && Number(prices[key].price) !== savedPrice) || (savedCostPrice > 0 && Number(prices[key].costPrice) !== savedCostPrice)) {
            if (savedPrice > 0) prices[key].price = savedPrice;
            if (savedCostPrice > 0) prices[key].costPrice = savedCostPrice;
            this.saveAutoPrices(prices);
        }
    }
    registerPossibleNewItem(itemName, price) {
        this.registerOrderingItem(itemName, price);
    }
    renderApprovalInterface() {
        const box = document.getElementById('priceApprovalSection');
        const container = document.getElementById('approvalItemsList');
        if (this.pendingApprovals.length === 0) { box.classList.add('hidden'); return; }
        box.classList.remove('hidden');
        container.innerHTML = this.pendingApprovals.map((item, index) => `
            <div class="approval-item">
                <span>${item.name} (R ${item.price.toFixed(2)})</span>
                <div>
                    <button class="btn-primary" style="padding:2px 6px; font-size:11px;" onclick="inventoryPriceManager.approveSingle(${index})">Approve</button>
                    <button class="btn-danger" style="padding:2px 6px; font-size:11px;" onclick="inventoryPriceManager.rejectSingle(${index})">Ignore</button>
                </div>
            </div>`).join('');
    }
    approveSingle(index) {
        const target = this.pendingApprovals[index];
        let current = this.getAutoPrices();
        current[target.name.toLowerCase()] = { originalName: formatItemName(target.name), price: target.price };
        this.saveAutoPrices(current);
        this.pendingApprovals.splice(index, 1);
        this.renderApprovalInterface();
    }
    rejectSingle(index) {
        this.pendingApprovals.splice(index, 1);
        this.renderApprovalInterface();
    }
    approveAllPending() {
        let current = this.getAutoPrices();
        this.pendingApprovals.forEach(target => {
            current[target.name.toLowerCase()] = { originalName: formatItemName(target.name), price: target.price };
        });
        this.saveAutoPrices(current);
        this.pendingApprovals = [];
        this.renderApprovalInterface();
    }
    renderPriceManagementTable() {
        const tbody = document.getElementById('price-management-rows');
        if (!tbody) return;
        if (this.priceManagementEditing) return;
        const prices = this.getAutoPrices();
        const keys = Object.keys(prices);
        const editButton = document.getElementById('priceManagementEdit');
        const doneBar = document.getElementById('priceManagementDoneBar');
        if (editButton) { editButton.hidden = false; editButton.disabled = !keys.length; }
        if (doneBar) doneBar.hidden = true;
        if (!keys.length) { tbody.innerHTML = `<tr><td colspan="3" class="text-muted text-center">No stored auto-fill prices found.</td></tr>`; return; }
        tbody.innerHTML = keys.map(k => `
            <tr data-price-key="${this.escapeAttribute(k)}">
                <td><input type="text" data-price-field="name" aria-label="Item name" value="${this.escapeAttribute(formatItemName(prices[k].originalName))}" readonly></td>
                <td><input type="number" data-price-field="price" aria-label="Sell price" min="0" step="0.01" value="${this.escapeAttribute(String(prices[k].price || 0))}" readonly></td>
                <td><input type="number" data-price-field="costPrice" aria-label="Cost price" min="0" step="0.01" value="${this.escapeAttribute(String(prices[k].costPrice || 0))}" readonly></td>
            </tr>`).join('');
    }
    startPriceManagementEdit() {
        const tbody = document.getElementById('price-management-rows');
        if (!tbody || this.priceManagementEditing) return;
        this.priceManagementSnapshot = JSON.stringify(this.getAutoPrices());
        this.priceManagementEditing = true;
        tbody.querySelectorAll('input').forEach(input => { input.readOnly = false; });
        document.getElementById('priceManagementEdit').hidden = true;
        document.getElementById('priceManagementDoneBar').hidden = false;
    }
    finishPriceManagementEdit() {
        if (!this.priceManagementEditing) return;
        const current = this.getAutoPrices();
        if (JSON.stringify(current) !== this.priceManagementSnapshot) {
            alert('Products or prices changed while you were editing. Close this screen and reopen it to review the latest values.');
            return;
        }
        const entries = [];
        const names = new Set();
        const rows = document.querySelectorAll('#price-management-rows tr[data-price-key]');
        for (const row of rows) {
            const nameInput = row.querySelector('[data-price-field="name"]');
            const priceInput = row.querySelector('[data-price-field="price"]');
            const costInput = row.querySelector('[data-price-field="costPrice"]');
            const name = nameInput.value.trim();
            const key = name.toLowerCase();
            if (!name || names.has(key)) {
                alert(!name ? 'Enter a name for every product.' : `Product names must be unique: ${name}`);
                nameInput.focus();
                return;
            }
            for (const input of [priceInput, costInput]) {
                if (!input.value.trim() || !input.checkValidity() || !Number.isFinite(Number(input.value))) {
                    alert('Enter a valid non-negative price for every product.');
                    input.focus();
                    return;
                }
            }
            names.add(key);
            entries.push([key, { ...current[row.dataset.priceKey], originalName: formatItemName(name), price: Number(priceInput.value), costPrice: Number(costInput.value) }]);
        }
        this.priceManagementEditing = false;
        this.priceManagementSnapshot = '';
        this.saveAutoPrices(Object.fromEntries(entries));
    }
    leavePriceManagementEdit() {
        if (!this.priceManagementEditing) return true;
        if (!confirm('Discard your unsaved product and price changes?')) return false;
        this.priceManagementEditing = false;
        this.priceManagementSnapshot = '';
        return true;
    }
}

class StockManager {
    constructor() {
        this.auditMode = false;
        this.sortKey = 'name';
        this.sortDirection = 1;
        this.stockBatchScans = [];
        this.cameraSessionId = 0;
        this.cameraScanPaused = false;
        this.pendingCameraScanCode = '';
        this.scanAudioContext = null;
    }

    prepareScanSound() {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;
        try {
            if (!this.scanAudioContext) this.scanAudioContext = new AudioContextClass();
            if (this.scanAudioContext.state === 'suspended') {
                this.scanAudioContext.resume().catch(error => console.warn('Could not enable barcode scan sound:', error));
            }
            return this.scanAudioContext;
        } catch (error) {
            console.warn('Could not prepare barcode scan sound:', error);
            return null;
        }
    }

    playScanSound() {
        const context = this.prepareScanSound();
        if (!context) return;
        try {
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            const now = context.currentTime;
            oscillator.frequency.setValueAtTime(880, now);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.exponentialRampToValueAtTime(0.12, now + 0.01);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start(now);
            oscillator.stop(now + 0.14);
        } catch (error) {
            console.warn('Could not play barcode scan sound:', error);
        }
    }

    getStoredStock() {
        try {
            return JSON.parse(localStorage.getItem('p3_stock_items') || '[]');
        } catch (error) {
            return [];
        }
    }

    setStoredStock(items) {
        localStorage.setItem('p3_stock_items', JSON.stringify(items));
    }

    getAuditLog() {
        try {
            return JSON.parse(localStorage.getItem('p3_stock_audit') || '[]');
        } catch (error) {
            return [];
        }
    }

    setAuditLog(items) {
        localStorage.setItem('p3_stock_audit', JSON.stringify(items));
    }

    ensureDefaultStock() {
        const current = this.getStoredStock();
        if (current.length) return current;
        const defaults = [
            { id: 1, barcode: '1001', name: 'Huletts 1kg', category: 'Groceries', supplier: 'Local Supply', costPrice: 40, sellPrice: 70, qty: 20, lowStockThreshold: 5, updatedAt: new Date().toISOString() },
            { id: 2, barcode: '1002', name: 'Powder Soap 500g', category: 'Household', supplier: 'Local Supply', costPrice: 25, sellPrice: 45, qty: 12, lowStockThreshold: 4, updatedAt: new Date().toISOString() },
            { id: 3, barcode: '1003', name: 'Polony 2.5kg', category: 'Meat', supplier: 'Local Supply', costPrice: 65, sellPrice: 110, qty: 9, lowStockThreshold: 3, updatedAt: new Date().toISOString() }
        ];
        this.setStoredStock(defaults);
        return defaults;
    }

    normalizeSearch(value) {
        return String(value || '').trim().toLowerCase();
    }

    findItemByBarcodeOrName(value) {
        const query = String(value || '').trim().toLowerCase();
        if (!query) return null;
        const items = this.getStoredStock();
        const barcodeMatch = items.find(item => String(item.barcode || '').trim().toLowerCase() === query || String(item.caseBarcode || '').trim().toLowerCase() === query);
        if (barcodeMatch) return barcodeMatch;
        return items.find(item => {
            const nameMatch = String(item.name || '').toLowerCase() === query;
            const containsName = String(item.name || '').toLowerCase().includes(query);
            return nameMatch || containsName;
        }) || null;
    }

    getLowStockItems() {
        return this.getStoredStock().filter(item => Number(item.qty || 0) <= Number(item.lowStockThreshold || 0));
    }

    renderLowStockAlert() {
        const banner = document.getElementById('stockLowAlertBanner');
        if (!banner) return;
        const lowItems = this.getLowStockItems();
        if (!lowItems.length) {
            banner.classList.add('hidden');
            banner.textContent = '';
            return;
        }
        banner.classList.remove('hidden');
        const names = lowItems.map(item => `${item.name} (${item.qty})`).join(', ');
        banner.textContent = `Low stock alert: ${names}`;
    }

    openStockItemForm(item = null) {
        const form = document.getElementById('stockFormCard');
        if (!form) return;
        this.stockBatchScans = [];
        const scanLog = document.getElementById('stockScannedBarcodes');
        if (scanLog) scanLog.value = '';
        const formTitle = document.getElementById('stockFormTitle');
        const fields = {
            barcode: document.getElementById('stockBarcodeInput'),
            caseBarcode: document.getElementById('stockCaseBarcodeInput'),
            unitsPerBox: document.getElementById('stockUnitsPerBoxInput'),
            name: document.getElementById('stockNameInput'),
            category: document.getElementById('stockCategoryInput'),
            supplier: document.getElementById('stockSupplierInput'),
            costPrice: document.getElementById('stockCostPriceInput'),
            sellPrice: document.getElementById('stockSellPriceInput'),
            qty: document.getElementById('stockQtyInput'),
            threshold: document.getElementById('stockThresholdInput')
        };

        if (formTitle) formTitle.textContent = item ? 'Edit Stock Item' : 'Add Stock Item';
        if (fields.barcode) fields.barcode.value = item?.barcode || '';
        if (fields.caseBarcode) fields.caseBarcode.value = item?.caseBarcode || '';
        if (fields.unitsPerBox) fields.unitsPerBox.value = item?.unitsPerBox ?? 1;
        if (fields.name) fields.name.value = item?.name || '';
        if (fields.category) fields.category.value = item?.category || '';
        if (fields.supplier) fields.supplier.value = item?.supplier || '';
        if (fields.costPrice) fields.costPrice.value = item?.costPrice ?? '';
        if (fields.sellPrice) fields.sellPrice.value = item?.sellPrice ?? '';
        if (fields.qty) fields.qty.value = item?.qty ?? '';
        if (fields.threshold) fields.threshold.value = item?.lowStockThreshold ?? '';
        inventoryPriceManager.renderStockFormSuggestions();
        form.classList.remove('hidden');
    }

    fillSuggestedStockPrices() {
        const name = document.getElementById('stockNameInput')?.value.trim() || '';
        const suggestion = inventoryPriceManager.lookupPrice(name);
        if (!suggestion) return;
        const savedItem = this.getStoredStock().some(item => String(item.barcode || '').trim() && String(item.name || '').trim().toLowerCase() === name.toLowerCase());
        if (savedItem) return;
        const sellPrice = document.getElementById('stockSellPriceInput');
        const costPrice = document.getElementById('stockCostPriceInput');
        if (sellPrice && Number(suggestion.price) > 0) sellPrice.value = Number(suggestion.price).toFixed(2);
        if (costPrice && Number(suggestion.costPrice) > 0) costPrice.value = Number(suggestion.costPrice).toFixed(2);
    }

    closeStockItemForm() {
        const form = document.getElementById('stockFormCard');
        if (form) form.classList.add('hidden');
        this.stockBatchScans = [];
        ['stockBarcodeInput','stockCaseBarcodeInput','stockUnitsPerBoxInput','stockScannedBarcodes','stockNameInput','stockCategoryInput','stockSupplierInput','stockCostPriceInput','stockSellPriceInput','stockQtyInput','stockThresholdInput'].forEach(id => {
            const field = document.getElementById(id);
            if (field) field.value = '';
        });
    }

    addStockItemBarcode(barcode) {
        const value = String(barcode || '').trim();
        const input = document.getElementById('stockBarcodeInput');
        const quantityInput = document.getElementById('stockQtyInput');
        const scanLog = document.getElementById('stockScannedBarcodes');
        const status = document.getElementById('stockScannerStatus');
        if (!value || !input || !quantityInput) return;

        const currentBarcode = input.value.trim();
        if (currentBarcode && currentBarcode.toLowerCase() !== value.toLowerCase()) {
            if (status) status.innerHTML = '<span class="status-error">This form is already counting a different item barcode. Start a separate stock item for another product.</span>';
            return;
        }

        if (!currentBarcode) input.value = value;
        this.stockBatchScans.push(value);
        quantityInput.value = Math.max(0, Math.floor(Number(quantityInput.value) || 0)) + 1;
        if (scanLog) scanLog.value = this.stockBatchScans.join('\n');
        if (status) status.innerHTML = `<span class="status-success">Counted ${this.stockBatchScans.length} unit${this.stockBatchScans.length === 1 ? '' : 's'} for ${this.escapeHtml(value)}.</span>`;
        this.playScanSound();
    }

    clearStockBatchScans() {
        const quantityInput = document.getElementById('stockQtyInput');
        const scanLog = document.getElementById('stockScannedBarcodes');
        const status = document.getElementById('stockScannerStatus');
        if (quantityInput) quantityInput.value = Math.max(0, (Number(quantityInput.value) || 0) - this.stockBatchScans.length);
        this.stockBatchScans = [];
        if (scanLog) scanLog.value = '';
        if (status) status.textContent = 'Scanned units cleared.';
    }

    saveStockItem() {
        const values = {
            barcode: document.getElementById('stockBarcodeInput')?.value.trim() || '',
            caseBarcode: document.getElementById('stockCaseBarcodeInput')?.value.trim() || '',
            unitsPerBox: Number(document.getElementById('stockUnitsPerBoxInput')?.value || 1),
            name: document.getElementById('stockNameInput')?.value.trim() || '',
            category: document.getElementById('stockCategoryInput')?.value.trim() || 'General',
            supplier: document.getElementById('stockSupplierInput')?.value.trim() || 'Unknown',
            costPrice: Number(document.getElementById('stockCostPriceInput')?.value || 0),
            sellPrice: Number(document.getElementById('stockSellPriceInput')?.value || 0),
            qty: Number(document.getElementById('stockQtyInput')?.value || 0),
            lowStockThreshold: Number(document.getElementById('stockThresholdInput')?.value || 0)
        };

        if (!values.name) return alert('Item name is required.');
        if (!Number.isFinite(values.sellPrice) || values.sellPrice < 0) return alert('Please enter a valid selling price.');
        if (!Number.isInteger(values.unitsPerBox) || values.unitsPerBox < 1) return alert('Units per box must be a whole number greater than zero.');

        const items = this.getStoredStock();
        if (!values.barcode) values.barcode = this.generateBarcode(items);
        if (values.caseBarcode && values.caseBarcode.toLowerCase() === values.barcode.toLowerCase()) return alert('The box barcode must differ from the item barcode.');
        const existingIndex = items.findIndex(item => String(item.barcode || '').toLowerCase() === values.barcode.toLowerCase() || String(item.name || '').toLowerCase() === values.name.toLowerCase());
        const duplicateBarcode = items.some((item, index) => index !== existingIndex && [item.barcode, item.caseBarcode].some(barcode => String(barcode || '').trim().toLowerCase() === values.barcode.toLowerCase()));
        if (duplicateBarcode) return alert('This item barcode is already assigned to another item.');
        const duplicateCaseBarcode = values.caseBarcode && items.some((item, index) => index !== existingIndex && [item.barcode, item.caseBarcode].some(barcode => String(barcode || '').trim().toLowerCase() === values.caseBarcode.toLowerCase()));
        if (duplicateCaseBarcode) return alert('This box barcode is already assigned to another item.');

        const preparedItem = {
            id: existingIndex >= 0 ? items[existingIndex].id : Date.now(),
            barcode: values.barcode,
            caseBarcode: values.caseBarcode,
            unitsPerBox: values.unitsPerBox,
            name: values.name,
            category: values.category,
            supplier: values.supplier,
            costPrice: Math.max(0, values.costPrice || 0),
            sellPrice: Math.max(0, values.sellPrice || 0),
            qty: Math.max(0, Math.round(values.qty || 0)),
            lowStockThreshold: Math.max(0, Math.round(values.lowStockThreshold || 0)),
            updatedAt: new Date().toISOString()
        };

        if (existingIndex >= 0) {
            items[existingIndex] = { ...items[existingIndex], ...preparedItem };
        } else {
            items.push(preparedItem);
        }

        this.setStoredStock(items);
        inventoryPriceManager.registerOrderingItem(preparedItem.name, preparedItem.sellPrice, preparedItem.costPrice);
        th
        is.renderStockTable();
        this.closeStockItemForm();
        this.renderLowStockAlert();
        alert('Stock item saved successfully.');
    }

    generateBarcode(items = this.getStoredStock()) {
        let barcode;
        do {
            barcode = `AUTO${Date.now()}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
        } while (items.some(item => String(item.barcode || '').toLowerCase() === barcode.toLowerCase()));
        return barcode;
    }

    editStockItem(id) {
        const items = this.getStoredStock();
        const item = items.find(entry => Number(entry.id) === Number(id));
        if (item) this.openStockItemForm(item);
    }

    sortStockItems(key) {
        const items = this.getStoredStock();
        if (this.sortKey === key) this.sortDirection *= -1;
        this.sortKey = key;
        const sorted = [...items].sort((left, right) => {
            const leftValue = left[key] ?? '';
            const rightValue = right[key] ?? '';
            const compareResult = String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true });
            return compareResult * this.sortDirection;
        });
        this.setStoredStock(sorted);
        this.renderStockTable();
    }

    renderStockTable() {
        const tbody = document.getElementById('stockTableBody');
        if (!tbody) return;
        const query = this.normalizeSearch(document.getElementById('stockSearchInput')?.value);
        const items = this.getStoredStock().filter(item => !query || String(item.name || '').toLowerCase().includes(query) || String(item.barcode || '').toLowerCase().includes(query) || String(item.category || '').toLowerCase().includes(query));
        if (!items.length) {
            tbody.innerHTML = '<tr><td colspan="7" class="text-muted text-center">No stock items found.</td></tr>';
            this.renderLowStockAlert();
            return;
        }

        tbody.innerHTML = items.map(item => `
            <tr class="${Number(item.qty || 0) <= Number(item.lowStockThreshold || 0) ? 'low-stock-row' : ''}">
                <td>${this.escapeHtml(item.name || '-')}</td>
                <td>${this.escapeHtml(item.barcode || '-')}</td>
                <td>${this.escapeHtml(item.category || '-')}</td>
                <td>R ${Number(item.costPrice || 0).toFixed(2)}</td>
                <td>R ${Number(item.sellPrice || 0).toFixed(2)}</td>
                <td>${Number(item.qty || 0)}</td>
                <td>
                    <div class="stock-actions">
                        <button type="button" class="inline-btn-square small-stock-btn" onclick="stockManager.updateItemQty(${item.id}, 1, 'restock')">+</button>
                        <button type="button" class="inline-btn-square small-stock-btn" onclick="stockManager.updateItemQty(${item.id}, 1, 'sold')">-</button>
                        <button type="button" class="btn-primary btn-inline" onclick="stockManager.editStockItem(${item.id})">Edit</button>
                        <button type="button" class="btn-danger btn-inline" onclick="stockManager.deleteItem(${item.id})">Delete</button>
                    </div>
                </td>
            </tr>`).join('');

        this.renderLowStockAlert();
    }

    escapeHtml(value) {
        return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    deleteItem(id) {
        const items = this.getStoredStock().filter(item => Number(item.id) !== Number(id));
        this.setStoredStock(items);
        this.renderStockTable();
    }

    updateItemQty(id, increment, mode = 'restock') {
        const items = this.getStoredStock();
        const item = items.find(entry => Number(entry.id) === Number(id));
        if (!item) return;

        if (mode === 'sold') {
            item.qty = Math.max(0, Number(item.qty || 0) - increment);
        } else {
            item.qty = Math.max(0, Number(item.qty || 0) + increment);
        }
        item.updatedAt = new Date().toISOString();

        const auditEvent = {
            id: Date.now(),
            itemId: item.id,
            name: item.name,
            barcode: item.barcode,
            mode,
            qty: increment,
            remaining: item.qty,
            timestamp: new Date().toISOString()
        };

        const auditLog = this.getAuditLog();
        auditLog.push(auditEvent);
        this.setAuditLog(auditLog);
        this.setStoredStock(items);
        this.renderStockTable();
    }

    toggleAuditMode() {
        this.auditMode = !this.auditMode;
        const panel = document.getElementById('stockAuditPanel');
        if (panel) panel.classList.toggle('hidden', !this.auditMode);
        const summary = document.getElementById('stockAuditSummary');
        if (summary) summary.textContent = this.auditMode ? 'Audit mode enabled. Count stock and export later.' : 'Audit mode disabled.';
    }

    startAuditMode() {
        this.auditMode = true;
        const panel = document.getElementById('stockAuditPanel');
        if (panel) panel.classList.remove('hidden');
        const summary = document.getElementById('stockAuditSummary');
        if (summary) summary.textContent = 'Scanning and counting in progress...';
    }

    clearAuditCounts() {
        this.setAuditLog([]);
        const summary = document.getElementById('stockAuditSummary');
        if (summary) summary.textContent = 'Audit log cleared.';
    }

    exportCurrentStockCsv() {
        const items = this.getStoredStock();
        const rows = [
            ['Name', 'Barcode', 'Category', 'Supplier', 'Cost Price', 'Sell Price', 'Qty', 'Threshold'],
            ...items.map(item => [item.name, item.barcode, item.category, item.supplier, item.costPrice, item.sellPrice, item.qty, item.lowStockThreshold])
        ];
        this.downloadCsv(rows, 'stock-report.csv');
    }

    exportAuditCsv() {
        const records = this.getAuditLog();
        const rows = [
            ['Timestamp', 'Name', 'Barcode', 'Action', 'Qty', 'Remaining'],
            ...records.map(entry => [entry.timestamp, entry.name, entry.barcode, entry.mode, entry.qty, entry.remaining])
        ];
        this.downloadCsv(rows, 'stock-audit.csv');
    }

    downloadCsv(rows, filename) {
        const csv = rows.map(row => row.map(value => `"${String(value ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    }

    addBarcodeToCart() {
        const input = document.getElementById('stockScanBarcodeInput');
        const value = input?.value || '';
        this.processBarcode(value, 'cart');
    }

    openSaleWorkspace() {
        const modal = document.getElementById('saleWorkspaceModal');
        if (!modal) return;
        modal.style.display = 'flex';
        this.renderSaleWorkspace();
        document.getElementById('saleBarcodeInput')?.focus();
    }

    closeSaleWorkspace() {
        const modal = document.getElementById('saleWorkspaceModal');
        if (modal) modal.style.display = 'none';
    }

    renderSaleWorkspace() {
        const list = document.getElementById('saleWorkspaceItems');
        const total = document.getElementById('saleWorkspaceTotal');
        if (!list || !total || typeof cartManager === 'undefined') return;
        const items = cartManager.cart.filter(item => item.name !== 'Sample Product');
        list.innerHTML = items.length
            ? items.map(item => `<div class="sale-line"><span>${this.escapeHtml(item.name)} x${Number(item.qty || 0)}</span><strong>R ${(Number(item.price || 0) * Number(item.qty || 0)).toFixed(2)}</strong></div>`).join('')
            : '<p class="paragraph-small">Scan an item to start this sale.</p>';
        const totals = cartManager.calculateTotals();
        total.textContent = `R ${totals.total.toFixed(2)}`;
    }

    syncSaleCustomer() {
        const value = document.getElementById('saleCustomerInput')?.value.trim() || '';
        const client = document.getElementById('client');
        if (client) client.value = value;
        cartManager.updateUI();
    }

    syncSalePayment() {
        const paid = document.getElementById('saleCashInput')?.value || '';
        const online = document.getElementById('saleOnlineInput')?.value || '';
        const paidField = document.getElementById('paid');
        const onlineField = document.getElementById('online');
        if (paidField) paidField.value = paid;
        if (onlineField) onlineField.value = online;
        cartManager.updateUI();
        this.renderSaleWorkspace();
    }

    fillManualSalePrice() {
        const name = document.getElementById('saleManualItemName')?.value.trim() || '';
        const priceInput = document.getElementById('saleManualItemPrice');
        if (!name || !priceInput) return;
        const managedPrice = inventoryPriceManager.lookupPrice(name);
        if (managedPrice) priceInput.value = Number(managedPrice.price).toFixed(2);
    }

    addManualSaleItem() {
        const nameInput = document.getElementById('saleManualItemName');
        const priceInput = document.getElementById('saleManualItemPrice');
        const quantityInput = document.getElementById('saleManualItemQty');
        const status = document.getElementById('saleManualItemStatus');
        const name = nameInput?.value.trim() || '';
        const price = Number(priceInput?.value || 0);
        const quantity = Math.max(1, Math.floor(Number(quantityInput?.value || 1)));

        if (!name) {
            if (status) status.innerHTML = '<span class="status-error">Enter an item name.</span>';
            return;
        }
        if (!Number.isFinite(price) || price <= 0) {
            if (status) status.innerHTML = '<span class="status-error">Enter a valid item price.</span>';
            return;
        }

        cartManager.cart = cartManager.cart.filter(item => item.name !== 'Sample Product');
        const existing = cartManager.cart.find(item => item.name.toLowerCase() === name.toLowerCase());
        if (existing) {
            existing.qty = Number(existing.qty || 0) + quantity;
            existing.price = price;
        } else {
            cartManager.cart.push({ id: Date.now(), name, price, qty: quantity, barcode: '' });
        }
        inventoryPriceManager.registerOrderingItem(name, price);
        cartManager.render();
        this.renderSaleWorkspace();
        if (status) status.innerHTML = `<span class="status-success">${name} added to this sale.</span>`;
        if (nameInput) nameInput.value = '';
        if (priceInput) priceInput.value = '';
        if (quantityInput) quantityInput.value = '1';
        nameInput?.focus();
    }

    saveSaleFromWorkspace() {
        this.syncSaleCustomer();
        this.syncSalePayment();
        cartManager.saveReceipt().then(() => this.renderSaleWorkspace());
    }

    lookupBarcodeFromInput() {
        const input = document.getElementById('stockScannerManualInput');
        const value = input?.value || '';
        const mode = ['stock', 'stockCase', 'cart', 'sale'].includes(this.currentScanMode) ? this.currentScanMode : 'lookup';
        this.processBarcode(value, mode);
    }

    processBarcode(barcode, mode = 'cart', requestedQuantity, soundAlreadyPlayed = false) {
        const value = String(barcode || '').trim();
        const statusId = mode === 'cart' ? 'stockScanStatus' : mode === 'sale' ? 'saleScanStatus' : 'stockScannerStatus';
        const status = document.getElementById(statusId);
        if (!value) {
            if (status) status.innerHTML = '<span class="status-error">No barcode entered.</span>';
            return;
        }

        if (mode === 'stock' || mode === 'stockCase') {
            if (mode === 'stock') {
                this.addStockItemBarcode(value);
                return;
            }
            const barcodeInput = document.getElementById(mode === 'stockCase' ? 'stockCaseBarcodeInput' : 'stockBarcodeInput');
            if (barcodeInput) barcodeInput.value = value;
            const scannerStatus = document.getElementById('stockScannerStatus');
            if (scannerStatus) scannerStatus.innerHTML = '<span class="status-success">Pack barcode captured. Complete and save the item.</span>';
            this.playScanSound();
            this.closeScannerModal();
            return;
        }
        const item = this.findItemByBarcodeOrName(value);
        if (!item) {
            if (status) status.innerHTML = '<span class="status-error">Item not found in stock list.</span>';
            if (mode === 'cart' && document.getElementById('stockScannerModal')?.style.display === 'flex') {
                const scannerStatus = document.getElementById('stockScannerStatus');
                if (scannerStatus) scannerStatus.innerHTML = '<span class="status-error">Item not found in stock list.</span>';
            }
            return;
        }

        if (mode === 'cart' || mode === 'sale') {
            const isBoxBarcode = String(item.caseBarcode || '').trim().toLowerCase() === value.toLowerCase();
            const quantity = requestedQuantity === undefined
                ? (isBoxBarcode ? Math.max(1, Math.round(Number(item.unitsPerBox) || 1)) : 1)
                : Number(requestedQuantity);
            if (!Number.isInteger(quantity) || quantity < 1) {
                if (status) status.innerHTML = '<span class="status-error">Quantity must be a whole number greater than zero.</span>';
                return;
            }
            if (!soundAlreadyPlayed) this.playScanSound();
            const existing = cartManager.cart.find(cartItem => cartItem.name.toLowerCase() === item.name.toLowerCase());
            if (existing) { existing.qty += quantity; }
            else { cartManager.cart.push({ id: Date.now(), name: item.name, price: Number(item.sellPrice || 0), qty: quantity }); }
            cartManager.render();
            this.renderSaleWorkspace();
            const successMessage = `<span class="status-success">Added ${quantity} x ${this.escapeHtml(item.name)} to cart.</span>`;
            if (status) status.innerHTML = successMessage;
            if (mode === 'cart' && document.getElementById('stockScannerModal')?.style.display === 'flex') {
                const scannerStatus = document.getElementById('stockScannerStatus');
                if (scannerStatus) scannerStatus.innerHTML = successMessage;
            }
            const inputBox = document.getElementById(mode === 'sale' ? 'saleBarcodeInput' : 'stockScanBarcodeInput');
            if (inputBox) inputBox.value = '';
            return;
        }

        if (!soundAlreadyPlayed) this.playScanSound();
        if (status) status.innerHTML = `<span class="status-success">${item.name} is in stock (${item.qty} items available).</span>`;
        const inputBox = document.getElementById('stockScannerManualInput');
        if (inputBox) inputBox.value = '';
    }

    promptCameraScanQuantity(barcode) {
        const item = this.findItemByBarcodeOrName(barcode);
        if (!item) {
            this.processBarcode(barcode, 'cart');
            return;
        }
        const quantityPanel = document.getElementById('stockScanQuantityPanel');
        const itemLabel = document.getElementById('stockScanQuantityItem');
        const quantityInput = document.getElementById('stockScanQuantityInput');
        if (!quantityPanel || !itemLabel || !quantityInput) {
            this.processBarcode(barcode, 'cart');
            return;
        }

        this.playScanSound();
        this.pendingCameraScanCode = barcode;
        this.cameraScanPaused = true;
        const isBoxBarcode = String(item.caseBarcode || '').trim().toLowerCase() === String(barcode).trim().toLowerCase();
        itemLabel.textContent = item.name;
        quantityInput.value = String(isBoxBarcode ? Math.max(1, Math.round(Number(item.unitsPerBox) || 1)) : 1);
        quantityPanel.classList.remove('hidden');
        const status = document.getElementById('stockScannerStatus');
        if (status) status.textContent = 'Enter the quantity, then add it or skip to scan the next item.';
        quantityInput.focus();
        quantityInput.select();
    }

    confirmCameraScanQuantity() {
        const quantityInput = document.getElementById('stockScanQuantityInput');
        const quantity = Number(quantityInput?.value);
        if (!Number.isInteger(quantity) || quantity < 1) {
            const status = document.getElementById('stockScannerStatus');
            if (status) status.innerHTML = '<span class="status-error">Enter a whole quantity greater than zero.</span>';
            quantityInput?.focus();
            return;
        }

        const barcode = this.pendingCameraScanCode;
        if (!barcode) return;
        this.pendingCameraScanCode = '';
        this.cameraScanPaused = false;
        document.getElementById('stockScanQuantityPanel')?.classList.add('hidden');
        this.processBarcode(barcode, 'cart', quantity, true);
    }

    cancelCameraScanQuantity() {
        this.pendingCameraScanCode = '';
        this.cameraScanPaused = false;
        document.getElementById('stockScanQuantityPanel')?.classList.add('hidden');
        const status = document.getElementById('stockScannerStatus');
        if (status) status.textContent = 'Skipped. Scan the next item.';
    }

    openScannerModal(mode = 'cart') {
        const modal = document.getElementById('stockScannerModal');
        if (!modal) return;
        this.prepareScanSound();
        this.closeScannerModal();
        this.currentScanMode = mode;
        modal.style.display = 'flex';
        const sessionId = ++this.cameraSessionId;
        const quantityPanel = document.getElementById('stockScanQuantityPanel');
        if (quantityPanel) quantityPanel.classList.add('hidden');
        this.pendingCameraScanCode = '';
        this.cameraScanPaused = false;
        if (!('BarcodeDetector' in window)) {
            const fallback = document.getElementById('stockScannerFallback');
            if (fallback) fallback.classList.remove('hidden');
            const video = document.getElementById('stockScannerVideo');
            if (video) video.srcObject = null;
            return;
        }
        const fallback = document.getElementById('stockScannerFallback');
        if (fallback) fallback.classList.add('hidden');
        const video = document.getElementById('stockScannerVideo');
        if (!video) return;

        if (!navigator.mediaDevices?.getUserMedia) {
            if (fallback) fallback.classList.remove('hidden');
            return;
        }
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(stream => {
            if (sessionId !== this.cameraSessionId || modal.style.display === 'none') {
                stream.getTracks().forEach(track => track.stop());
                return;
            }
            video.srcObject = stream;
            const barcodeDetector = new BarcodeDetector({ formats: ['code_128', 'ean_13', 'qr_code', 'upc_a', 'code_39'] });
            let lastDetectedCode = '';
            let absentSince = 0;
            const scanLoop = async () => {
                if (sessionId !== this.cameraSessionId || modal.style.display === 'none') return;
                try {
                    const barcodes = this.cameraScanPaused ? [] : await barcodeDetector.detect(video);
                    if (barcodes && barcodes.length) {
                        const code = barcodes[0].rawValue;
                        const normalizedCode = String(code || '').trim().toLowerCase();
                        if (normalizedCode !== lastDetectedCode) {
                            lastDetectedCode = normalizedCode;
                            if (mode === 'cart') this.promptCameraScanQuantity(code);
                            else {
                                this.processBarcode(code, mode);
                                if (mode !== 'stock') {
                                    this.closeScannerModal();
                                    return;
                                }
                            }
                        }
                        absentSince = 0;
                    } else if (!this.cameraScanPaused && lastDetectedCode) {
                        if (!absentSince) absentSince = Date.now();
                        else if (Date.now() - absentSince >= 1500) {
                            lastDetectedCode = '';
                            absentSince = 0;
                        }
                    }
                } catch (error) {
                    console.warn('Barcode scan failed:', error);
                }
                if (sessionId === this.cameraSessionId && modal.style.display !== 'none') {
                    requestAnimationFrame(scanLoop);
                }
            };
            scanLoop();
        }).catch(error => {
            if (sessionId !== this.cameraSessionId) return;
            console.warn('Camera access unavailable for stock scanner:', error);
            if (fallback) fallback.classList.remove('hidden');
        });
    }

    closeScannerModal() {
        this.cameraSessionId += 1;
        this.pendingCameraScanCode = '';
        this.cameraScanPaused = false;
        document.getElementById('stockScanQuantityPanel')?.classList.add('hidden');
        const modal = document.getElementById('stockScannerModal');
        if (modal) modal.style.display = 'none';
        const video = document.getElementById('stockScannerVideo');
        if (video && video.srcObject) {
            const stream = video.srcObject;
            stream.getTracks().forEach(track => track.stop());
            video.srcObject = null;
        }
    }

    decrementFromSale(items) {
        const stockItems = this.getStoredStock();
        items.forEach(saleItem => {
            const stockMatch = stockItems.find(stockItem => String(stockItem.name).toLowerCase() === String(saleItem.name).toLowerCase() || String(stockItem.barcode).toLowerCase() === String(saleItem.barcode || '').toLowerCase());
            if (!stockMatch) return;
            const requestedQty = Number(saleItem.qty || 0);
            const remaining = Math.max(0, Number(stockMatch.qty || 0) - requestedQty);
            stockMatch.qty = remaining;
            stockMatch.updatedAt = new Date().toISOString();
            const auditLog = this.getAuditLog();
            auditLog.push({
                id: Date.now() + Math.random(),
                itemId: stockMatch.id,
                name: stockMatch.name,
                barcode: stockMatch.barcode,
                mode: 'sale',
                qty: requestedQty,
                remaining,
                timestamp: new Date().toISOString()
            });
            this.setAuditLog(auditLog);
        });
        this.setStoredStock(stockItems);
        this.renderStockTable();
        this.renderLowStockAlert();
    }
}

// ─── 5. CART & TRANSACTION SYSTEM SYSTEM CORE ────────────────────────────────
class CartManager {
    constructor() { this.cart = []; }
    persistCart() {
        const savedCart = this.cart.filter(item => item.name !== 'Sample Product');
        if (savedCart.length) localStorage.setItem('p3_active_cart', JSON.stringify(savedCart));
        else localStorage.removeItem('p3_active_cart');
    }
    loadSavedCart() {
        try {
            const savedCart = JSON.parse(localStorage.getItem('p3_active_cart') || '[]');
            this.cart = Array.isArray(savedCart) && savedCart.length ? savedCart : [{ id: 1, name: 'Sample Product', price: 0, qty: 1 }];
        } catch (error) {
            this.cart = [{ id: 1, name: 'Sample Product', price: 0, qty: 1 }];
        }
    }
    importItems() {
        const bulkInput = document.getElementById('bulkData');
        const status = document.getElementById('importStatus');
        const lines = bulkInput.value.split('\n').filter(line => line.trim());
        const itemsByName = new Map();
        this.cart.filter(item => item.name !== 'Sample Product').forEach(item => {
            const key = String(item.name || '').trim().toLocaleLowerCase();
            if (!key) return;
            const existing = itemsByName.get(key);
            if (existing) existing.qty += Math.max(1, parseInt(item.qty, 10) || 1);
            else itemsByName.set(key, { ...item, qty: Math.max(1, parseInt(item.qty, 10) || 1) });
        });
        const pastedNames = new Set();
        lines.forEach(line => {
            if (!line.trim()) return;
            const clean = line.trim(); let parts = clean.split(/\s+/), qty = 1;
            if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) qty = parseInt(parts.pop());
            const nameConstruct = parts.join(' ');
            if (!nameConstruct) return;
            const key = nameConstruct.toLocaleLowerCase();
            const existing = itemsByName.get(key);
            if (existing) {
                existing.qty += qty;
            } else {
                const match = inventoryPriceManager.lookupPrice(nameConstruct);
                const historicalPrice = match ? match.price : 0;
                inventoryPriceManager.registerOrderingItem(nameConstruct, historicalPrice);
                itemsByName.set(key, { id: Math.floor(Date.now() + Math.random() * 1000), name: nameConstruct, price: historicalPrice, qty });
            }
            pastedNames.add(key);
        });
        if (!pastedNames.size) {
            if (status) status.innerHTML = '<span class="status-error">Please paste at least one item.</span>';
            return;
        }
        this.cart = Array.from(itemsByName.values());
        bulkInput.value = '';
        this.render();
        const firstPriceInput = document.querySelector('.item-row input[type="number"]:not(.qty-box)');
        if (status) status.innerHTML = `<span class="status-success">${pastedNames.size} unique item${pastedNames.size === 1 ? '' : 's'} added. Add price${pastedNames.size === 1 ? '' : 's'} now.</span>`;
        if (firstPriceInput) {
            firstPriceInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
            firstPriceInput.focus();
        }
    }
    renderImportPreview() {
        const input = document.getElementById('bulkData');
        const preview = document.getElementById('bulkImportPreview');
        if (!input || !preview) return;
        const previewItems = new Map();
        input.value.split('\n').forEach(line => {
            const parts = line.trim().split(/\s+/);
            if (!parts[0]) return;
            let qty = 1;
            if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) qty = Math.max(1, parseInt(parts.pop(), 10));
            const name = parts.join(' ');
            const key = name.toLocaleLowerCase();
            const existing = previewItems.get(key);
            if (existing) existing.qty += qty;
            else previewItems.set(key, { name, qty });
        });
        if (!previewItems.size) {
            preview.replaceChildren();
            preview.classList.add('hidden');
            return;
        }
        preview.innerHTML = `<strong>Import preview</strong><ul>${Array.from(previewItems.values()).map(item => `<li>${this.escapeHtml(item.name)} <span>×${item.qty}</span></li>`).join('')}</ul>`;
        preview.classList.remove('hidden');
    }
    renderBulkItemSuggestions() {
        const input = document.getElementById('bulkData');
        const list = document.getElementById('bulkItemSuggestions');
        if (!input || !list) return;
        const cursor = input.selectionStart;
        const lineStart = input.value.lastIndexOf('\n', cursor - 1) + 1;
        const nextNewline = input.value.indexOf('\n', cursor);
        const lineEnd = nextNewline === -1 ? input.value.length : nextNewline;
        const line = input.value.slice(lineStart, lineEnd).trim();
        const name = line.replace(/\s+\d+$/, '').trim();
        if (!name) {
            list.replaceChildren();
            list.classList.add('hidden');
            return;
        }
        const matches = prioritizeProductSuggestions(
            inventoryPriceManager.getProductSuggestions().filter(item => item.name.toLowerCase().includes(name.toLowerCase())),
            name
        ).slice(0, 8);
        list.innerHTML = matches.map(item => `
            <button type="button" class="bulk-item-suggestion" role="option" data-item-name="${this.escapeHtml(item.name)}">
                <span>${this.escapeHtml(item.name)}</span>
                ${item.price > 0 ? `<span>R ${item.price.toFixed(2)}</span>` : ''}
            </button>`).join('');
        list.classList.toggle('hidden', matches.length === 0);
    }
    selectBulkItemSuggestion(name) {
        const input = document.getElementById('bulkData');
        const list = document.getElementById('bulkItemSuggestions');
        if (!input || !list) return;
        const cursor = input.selectionStart;
        const lineStart = input.value.lastIndexOf('\n', cursor - 1) + 1;
        const nextNewline = input.value.indexOf('\n', cursor);
        const lineEnd = nextNewline === -1 ? input.value.length : nextNewline;
        const line = input.value.slice(lineStart, lineEnd);
        const quantity = line.match(/(\s+\d+)\s*$/);
        const replacement = `${name}${quantity ? quantity[1] : ''}`;
        input.value = `${input.value.slice(0, lineStart)}${replacement}${input.value.slice(lineEnd)}`;
        const nextCursor = lineStart + replacement.length;
        input.setSelectionRange(nextCursor, nextCursor);
        list.replaceChildren();
        list.classList.add('hidden');
        input.focus();
    }
    escapeHtml(s) { return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;'); }

    render() {
        const list = document.getElementById('itemList');
        this.persistCart();
        list.innerHTML = this.cart.map(i => `
        <div class="item-row">
            <input type="text" list="managedProductSuggestions" autocomplete="off" value="${this.escapeHtml(i.name)}" placeholder="Item name" aria-label="Item name" onchange="cartManager.upd(${i.id},'name',this.value)">
            <input type="number" min="0" step="0.01" placeholder="Price" value="${this.escapeHtml(i.price)}" aria-label="Item price" onchange="cartManager.upd(${i.id},'price',this.value)">
            <input type="number" min="1" step="1" class="qty-box" value="${this.escapeHtml(i.qty)}" placeholder="Qty" aria-label="Quantity" oninput="cartManager.upd(${i.id},'qty',this.value)" onblur="cartManager.normalizeQty(${i.id},this.value)">
            <button class="inline-action-btn" title="Delete item" aria-label="Delete item" onclick="cartManager.del(${i.id})"><i class="fas fa-trash-alt" aria-hidden="true"></i></button>
        </div>`).join('');
        this.updateUI();
    }
    upd(id, f, v) {
        let item = this.cart.find(x => x.id === id); if (!item) return;
        if (f === 'price') {
            item[f] = v === '' ? 0 : Math.max(0, Number(v) || 0);
            inventoryPriceManager.registerPossibleNewItem(item.name, item[f]);
        } else if (f === 'qty') {
            if (v === '') return this.updateUI();
            item[f] = Math.max(1, parseInt(v, 10) || 1);
        } else {
            item[f] = v;
            const lookup = inventoryPriceManager.lookupPrice(v);
            if (lookup) { item.price = lookup.price; this.render(); return; }
        }
        if (f === 'price' || f === 'qty') {
            const activeInput = document.activeElement;
            if (activeInput && activeInput.closest('.item-row')) activeInput.value = String(item[f]);
        }
        this.updateUI();
    }
    normalizeQty(id, value) {
        const item = this.cart.find(x => x.id === id); if (!item) return;
        item.qty = Math.max(1, parseInt(value, 10) || 1);
        const activeInput = document.activeElement;
        if (activeInput && activeInput.closest('.item-row')) activeInput.value = String(item.qty);
        this.updateUI();
    }
    del(id) { this.cart = this.cart.filter(x => x.id !== id); this.render(); }
    addEmpty() { this.cart.push({ id: Math.floor(Date.now() + Math.random() * 1000), name: "Item", price: 0, qty: 1 }); this.render(); }
    handleClearCart() { if (confirm("Clear all items?")) { this.cart = []; this.render(); } }

    calculateTotals() {
        const settings = typeof authManager === 'undefined' ? {} : (authManager.settings || {});
        let sub = this.cart.reduce((s, i) => s + (parseFloat(i.price || 0) * parseInt(i.qty || 1)), 0),
            discountPct = settings.enableDiscount === false ? 0 : parseFloat(document.getElementById('discount').value || 0) / 100,
            discountAmt = sub * discountPct, subAfterDiscount = sub - discountAmt,
            txVal = subAfterDiscount * (settings.enableTax === false ? 0 : parseFloat(document.getElementById('tax').value || 0) / 100),
            total = subAfterDiscount + txVal,
            pd = parseFloat(document.getElementById('paid').value) || 0,
            onlinePaid = parseFloat(document.getElementById('online').value) || 0,
            totalPaid = pd + onlinePaid, change = totalPaid - total;
        return { sub, discountAmt, txVal, total, pd, onlinePaid, totalPaid, change };
    }

    editAdjustment(type) {
        if (!['tax', 'discount'].includes(type)) return;
        const enabled = type === 'tax' ? authManager.settings.enableTax : authManager.settings.enableDiscount;
        if (!enabled) return alert(`${type === 'tax' ? 'Tax' : 'Discount'} is disabled in profile settings.`);
        const input = document.getElementById(type);
        const current = Number(input.value || 0);
        const rawValue = prompt(`Enter ${type} percentage (0 to 100):`, current.toFixed(2));
        if (rawValue === null) return;
        const value = Number(rawValue);
        if (!Number.isFinite(value) || value < 0 || value > 100) {
            return alert(`Enter a ${type} percentage between 0 and 100.`);
        }
        input.value = value.toFixed(2);
        authManager.updateReceiptAdjustmentControls();
        this.updateUI();
    }

    updateUI() {
        if (typeof authManager !== 'undefined') authManager.updateReceiptAdjustmentControls();
        if (this.cart.length === 0) window.activeReceiptShareSnapshot = null;
        const receiptBox = document.getElementById('receipt-box'); if (!receiptBox) return;
        const data = this.calculateTotals();
        let storeName = document.getElementById('storeSelect').value || "My Store";
        const receiptPayload = window.getReceiptSharePayload?.();
        const receiptRef = receiptPayload?.id || '';
        let receiptLink = '';
        if (receiptPayload && window.activeReceiptShareSnapshot?.saved) {
            receiptLink = window.getReceiptShareLink();
        }

        document.getElementById('receipt-ui').innerHTML = `
            <div class="receipt-ui-container">
                <h1 class="receipt-store-name">${storeName}</h1>
                <p class="receipt-date">${new Date().toLocaleString()}</p>
                <p class="receipt-reference">Receipt Ref: ${receiptRef === RECEIPT_REF_PENDING ? 'Pending (press Finish)' : receiptRef}</p>
                <div class="receipt-divider"></div>
                <p class="receipt-client-line"><b>CLIENT:</b> ${document.getElementById('client').value || '-'}</p>
                <table class="receipt-table">
                    <thead>
                        <tr><th class="left">ORDER ITEMS</th><th class="center">QTY</th><th class="right">EACH</th><th class="right">TOTAL</th></tr>
                    </thead>
                    <tbody>
                        ${this.cart.map(i => {
                            const each = parseFloat(i.price || 0);
                            return `<tr><td class="receipt-item-name left">${formatItemName(i.name)}</td><td class="center">${i.qty}</td><td class="right">R ${each.toFixed(2)}</td><td class="right">R ${(each * i.qty).toFixed(2)}</td></tr>`;
                        }).join('')}
                    </tbody>
                </table>
                <div class="receipt-divider"></div>
                <div class="receipt-summary-row"><span>Subtotal</span><span>R ${data.sub.toFixed(2)}</span></div>
                ${data.discountAmt > 0 ? `<div class="receipt-summary-row discount"><span>Discount (${document.getElementById('discount').value}%)</span><span>-R ${data.discountAmt.toFixed(2)}</span></div>` : ''}
                ${data.txVal > 0 ? `<div class="receipt-summary-row"><span>Tax (${document.getElementById('tax').value}%)</span><span>R ${data.txVal.toFixed(2)}</span></div>` : ''}
                <div class="receipt-total-row"><span>TOTAL</span><span>R ${data.total.toFixed(2)}</span></div>
                ${data.totalPaid > 0 ? `
                    <div class="receipt-payments">
                        ${data.pd > 0 ? `<div class="receipt-payment-line"><span>Cash Paid</span><span>R ${data.pd.toFixed(2)}</span></div>` : ''}
                        ${data.onlinePaid > 0 ? `<div class="receipt-payment-line"><span>Card/S2S Paid</span><span>R ${data.onlinePaid.toFixed(2)}</span></div>` : ''}
                        <div class="receipt-change ${data.change >= 0 ? 'receipt-change-positive' : 'receipt-change-negative'}"><span>CHANGE</span><span>R ${data.change.toFixed(2)}</span></div>
                        ${data.change < 0 ? `<div class="receipt-due">AMOUNT DUE: R ${Math.abs(data.change).toFixed(2)}</div>` : ''}
                    </div>` : ''}
                <div class="receipt-qr-section"><div id="qr-place"></div></div>
                ${receiptLink ? '<p class="receipt-qr-note">SCAN TO VIEW CUSTOMER RECEIPT</p>' : ''}
                <p class="receipt-footer">This receipt is prepared by <strong>${authManager.currentUser ? authManager.currentUser.name : "Easy Receipt"}</strong></p>
            </div>`;

        const qrContainer = document.getElementById('qr-place');
        if (qrContainer && receiptLink) {
            try {
                const qr = new QRious({ element: document.createElement('canvas'), value: receiptLink, size: 200, level: 'L', padding: 12 });
                qrContainer.replaceChildren(qr.canvas);
            } catch (error) {
                console.error('Could not generate the customer receipt QR code.', error);
                qrContainer.textContent = 'QR unavailable. Share the receipt link instead.';
            }
        } else if (qrContainer) {
            qrContainer.replaceChildren();
        }
    }
    //==========Print and Save Receipt Logic===============

    


    async saveReceipt() {
    if (this.cart.length === 0) return alert("Cart is empty!");
    const clientName = document.getElementById('client').value.trim();
    if (!clientName) return alert("Please type or choose a customer name to authorize log saving.");
    //if there is no payment made, confirm if the user wants to proceed 

    const totals = this.calculateTotals();
    const receiptId = Date.now();
    this.updateUI();
    let receiptPayload = window.getReceiptSharePayload();
    if (window.activeReceiptShareSnapshot?.saved && !window.activeReceiptShareSnapshot.published) {
        try {
            const retryLink = window.createReceiptShareLink(receiptPayload);
            if (typeof window.easyReceiptPublishReceipt !== 'function') {
                throw new Error('The receipt sharing service is unavailable.');
            }
            await window.easyReceiptPublishReceipt(receiptPayload);
            const stillCurrent = window.activeReceiptShareSnapshot?.payload.id === receiptPayload.id;
            if (stillCurrent) window.activeReceiptShareSnapshot.published = true;
            const savedReceipts = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
            const savedReceipt = savedReceipts.find(item => item.receiptRef === receiptPayload.id);
            if (savedReceipt) savedReceipt.shareUrl = retryLink;
            this.updateUI();
            if (stillCurrent && savedReceipt && window.html2canvas) {
                try {
                    const receiptCanvas = await html2canvas(document.getElementById('receipt-box'), { scale: 2, backgroundColor: '#ffffff' });
                    savedReceipt.image = receiptCanvas.toDataURL('image/png');
                } catch (error) {
                    console.warn('Could not update the saved receipt image with its QR code.', error);
                }
            }
            localStorage.setItem('p3_pos_snapshots', JSON.stringify(savedReceipts));
            return alert('The saved receipt short link is now ready.');
        } catch (error) {
            console.error('Could not publish the saved customer receipt link.', error);
            return alert(`Receipt is already saved, but its short customer link could not be published: ${error.message}`);
        }
    }
    if (window.activeReceiptShareSnapshot?.saved) return;
    const existingSnapshots = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
    const duplicateReceipt = findSameDayDuplicateReceipt({
        client: clientName,
        total: totals.total,
        items: this.cart
    }, existingSnapshots);
    if (duplicateReceipt) {
        if (!confirm(buildDuplicateReceiptConfirmationMessage(clientName, duplicateReceipt))) return;
    } else if (!confirm(buildNewReceiptConfirmationMessage(clientName, this.cart, totals.total))) {
        return;
    }
    const receiptRef = receiptPayload.id === RECEIPT_REF_PENDING ? nextDailyReceiptReference() : receiptPayload.id;
    receiptPayload.id = receiptRef;
    this.updateUI();
    let shareUrl = '';
    const createdAt = new Date();
    const timestampStr = createdAt.toLocaleString();
    const activeStore = document.getElementById('storeSelect').value;

    let snapshotImage = '';
    if (window.html2canvas) {
        const receiptCanvas = await html2canvas(document.getElementById('receipt-box'), { scale: 2, backgroundColor: '#ffffff' });
        snapshotImage = receiptCanvas.toDataURL('image/png');
    }
    let snaps = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
    snaps.push({ 
        id: receiptId, 
        receiptRef,
        shareUrl,
        timestamp: timestampStr, 
        createdAt: createdAt.toISOString(),
        store: activeStore, 
        client: clientName, 
        paid: totals.totalPaid, 
        total: totals.total,
        cartSnapshot: [...this.cart],
        image: snapshotImage
    });
    localStorage.setItem('p3_pos_snapshots', JSON.stringify(snaps));
    if (window.activeReceiptShareSnapshot) {
        window.activeReceiptShareSnapshot.saved = true;
        window.activeReceiptShareSnapshot.published = false;
    }

    let shareError = null;
    try {
        shareUrl = window.createReceiptShareLink(receiptPayload);
        if (typeof window.easyReceiptPublishReceipt !== 'function') {
            throw new Error('The receipt sharing service is unavailable.');
        }
        await window.easyReceiptPublishReceipt(receiptPayload);
    } catch (error) {
        shareError = error;
        console.error('Could not publish the saved customer receipt link.', error);
    }
    if (shareError) this.updateUI();
    if (!shareError) {
        const stillCurrent = window.activeReceiptShareSnapshot?.payload.id === receiptPayload.id;
        if (stillCurrent) window.activeReceiptShareSnapshot.published = true;
        this.updateUI();
        const savedReceipt = snaps[snaps.length - 1];
        savedReceipt.shareUrl = shareUrl;
        if (stillCurrent && window.html2canvas) {
            try {
                const receiptCanvas = await html2canvas(document.getElementById('receipt-box'), { scale: 2, backgroundColor: '#ffffff' });
                savedReceipt.image = receiptCanvas.toDataURL('image/png');
            } catch (error) {
                console.warn('Could not update the saved receipt image with its QR code.', error);
            }
        }
        localStorage.setItem('p3_pos_snapshots', JSON.stringify(snaps));
    }
    
    // Automatically triggers ledger calculation data distribution inside Customer Directory
    customerManager.logCustomerReceipt(clientName, {
        id: receiptId,
        receiptRef,
        timestamp: timestampStr,
        store: activeStore,
        total: totals.total,
        paid: (parseFloat(document.getElementById('paid').value) || 0) + (parseFloat(document.getElementById('online').value) || 0),
        items: [...this.cart]
    });

    if (typeof stockManager?.decrementFromSale === 'function') {
        try {
            stockManager.decrementFromSale(this.cart.map(item => ({
                name: item.name,
                qty: Number(item.qty || 0),
                barcode: item.barcode || ''
            })));
        } catch (error) {
            console.warn('Stock decrement after receipt failed:', error);
        }
    }

    if (typeof buildStatementRows === 'function') buildStatementRows(); 
    if (typeof renderSavedReceipts === 'function') renderSavedReceipts(); 
    
    alert(shareError
        ? `Receipt saved, but its short customer link could not be published: ${shareError.message}`
        : "Receipt saved and its short customer link is ready.");
}
    getLocalDateKey(value) {
        const date = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
    }

    normalizeCart(cart) {
        return (cart || []).map(item => [
            String(item.name || '').trim().toLowerCase(),
            Number(item.qty) || 0,
            Number(item.price) || 0
        ]).sort((a, b) => String(a[0]).localeCompare(String(b[0])) || a[2] - b[2] || a[1] - b[1]);
    }

    isSameCart(leftCart, rightCart) {
        return JSON.stringify(this.normalizeCart(leftCart)) === JSON.stringify(this.normalizeCart(rightCart));
    }

    // Returns where an identical cart already exists for this customer: a pending draft or today's saved history.
    findSimilarCart(clientName, cart, drafts) {
        const today = this.getLocalDateKey(new Date());
        const name = clientName.toLowerCase();
        if (drafts.some(draft => draft.client && draft.client.toLowerCase() === name && this.isSameCart(draft.cart, cart))) return 'draft';
        const customer = customerManager.getSavedCustomers().find(saved => saved.name && saved.name.toLowerCase() === name);
        const inHistory = customer?.history?.some(entry =>
            this.getLocalDateKey(entry.id || entry.timestamp) === today && this.isSameCart(entry.items, cart));
        return inHistory ? 'history' : '';
    }

    async saveCurrentDraft(options = {}) {
        if (this.cart.length === 0) return alert("Cart is empty!");
        const clientName = document.getElementById('client').value.trim();
        if (!clientName) return alert("Please specify a customer name before saving the draft.");
        
        const totals = this.calculateTotals();
        const timestampStr = new Date().toLocaleString();
        const activeStore = document.getElementById('storeSelect').value;

        let drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
        const finished = window.activeReceiptShareSnapshot?.saved ? window.activeReceiptShareSnapshot : null;
        const draftReceipt = finished ? { payload: finished.payload, signature: finished.signature, saved: true, published: !!finished.published } : null;
        // A finished receipt keeps its reference, so saving it again just refreshes its existing draft.
        const existingDraft = draftReceipt && drafts.find(item => item.receipt?.payload?.id === draftReceipt.payload.id);
        const similar = existingDraft ? '' : this.findSimilarCart(clientName, this.cart, drafts);
        if (similar && !draftReceipt) {
            // Automatic backups never nag or duplicate; only a manual save can override after confirmation.
            if (options.auto) return;
            const where = similar === 'draft' ? 'is already in the saved drafts' : 'was already saved today';
            const again = await window.confirmChoice('Similar cart found',
                `This same cart for ${clientName} ${where}. Save it again as another draft?`, 'Save again', 'Cancel');
            if (!again) return;
            drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
        }
        const receiptId = Date.now();
        const draftData = {
            timestamp: timestampStr,
            store: activeStore,
            client: clientName,
            tax: document.getElementById('tax').value,
            discount: document.getElementById('discount').value,
            paid: document.getElementById('paid').value,
            online: document.getElementById('online').value,
            cart: [...this.cart],
            receipt: draftReceipt
        };
        if (existingDraft) {
            Object.assign(existingDraft, draftData);
            localStorage.setItem('p3_pos_drafts', JSON.stringify(drafts));
            loadDrafts();
            return alert(`Draft updated. Receipt ${draftReceipt.payload.id} keeps its reference.`);
        }
        if (draftReceipt) {
            // The finished receipt is already in history, so only the draft is stored; no second ledger entry.
            if (options.auto) return;
            drafts.push({ id: receiptId, ...draftData });
            localStorage.setItem('p3_pos_drafts', JSON.stringify(drafts));
            loadDrafts();
            return alert(`Draft saved with receipt ${draftReceipt.payload.id}.`);
        }
        drafts.push({ id: receiptId, ...draftData });
        localStorage.setItem('p3_pos_drafts', JSON.stringify(drafts));
        
        // Match sync log mapping
        customerManager.logCustomerReceipt(clientName, {
            id: receiptId,
            timestamp: timestampStr,
            store: activeStore,
            total: totals.total,
            paid: totals.pd,
            online: totals.onlinePaid,
            items: [...this.cart]
        });

        loadDrafts(); 
        alert("Draft saved and customer accounts updated!");
    }
}
//share receipt


// ─── 6. OUTBOUND COMMUNICATIONS MANAGER ──────────────────────────────────────
class SupportManager {
    async handleEmailSubmit(e) {
        e.preventDefault();
        const btn = document.getElementById('sendButton');
        const status = document.getElementById('statusArea');
        const fileInput = document.getElementById('support-screenshot');
        const file = fileInput ? fileInput.files[0] : null;

        if (status) status.innerHTML = "";
        btn.innerHTML = "Sending...";
        btn.disabled = true;

        const payloadBase = {
            action: 'sendSupportEmail',
            subject: document.getElementById('subject').value,
            message: document.getElementById('message').value,
            toEmail: document.getElementById('toEmail').value,
            email: document.getElementById('toEmail').value.trim(),
            storeName: document.getElementById('storeSelect')?.value || 'My Store'
        };

        const loadFileAsBase64 = (file) => new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (ev) => resolve(ev.target.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });

        const sendPayload = async (base64 = "", name = "", type = "") => {
            const payload = { ...payloadBase, fileData: base64, fileName: name, fileType: type };
            const response = await fetch(SUPPORT_ATTACHMENTS_APPS_SCRIPT_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: JSON.stringify(payload)
            });
            const result = await response.json();
            if (!response.ok || !result.success) throw new Error(result.message || 'Support request could not be sent.');

            if (status) {
                status.innerHTML = "<span class='status-success'>✅ Request sent to server!</span>";
                setTimeout(() => { if (status) status.innerHTML = ""; }, 4000);
            }
            const emailForm = document.getElementById('emailForm');
            if (emailForm) emailForm.reset();
        };

        try {
            if (file) {
                const base64 = await loadFileAsBase64(file);
                await sendPayload(base64, file.name, file.type);
            } else {
                await sendPayload();
            }
        } catch (err) {
            console.error('Email send failed:', err);
            if (status) status.innerHTML = `<span class='status-error'>❌ Failed to send: ${err.message}</span>`;
        } finally {
            btn.disabled = false;
            btn.innerHTML = "🚀 Send Email";
        }
    }
}

// ─── INITIALIZATION & SYSTEM CONTROLS ────────────────────────────────────────
const authManager = new AuthManager();
const storeManager = new StoreManager();
const customerManager = new CustomerManager();
const inventoryPriceManager = new InventoryPriceManager();
const cartManager = new CartManager();
const stockManager = new StockManager();
const supportManager = new SupportManager();
Object.assign(window, { authManager, storeManager, customerManager, inventoryPriceManager, cartManager, stockManager, supportManager });

function setupNavigationControls() {
    const shiftButton = document.getElementById('btn-shift');
    const downButton = document.getElementById('btn-down');
    const returnButton = document.getElementById('btn-return');
    if (!shiftButton || !downButton || !returnButton) return;
    const navigationButtons = [shiftButton, downButton, returnButton];

    const getFields = () => Array.from(document.querySelectorAll('.item-row input'))
        .filter(field => !field.disabled && field.offsetWidth > 0 && field.offsetHeight > 0);
    let currentField = null;
    document.addEventListener('focusin', event => {
        if (event.target.matches('.item-row input, .item-row textarea, .item-row select')) currentField = event.target;
    });
    const activateButton = button => {
        navigationButtons.forEach(control => {
            const isActive = control === button;
            control.classList.toggle('active', isActive);
            control.setAttribute('aria-pressed', String(isActive));
        });
    };
    const focusField = field => {
        if (field) field.focus();
    };

    const moveForward = () => {
        const fields = getFields();
        if (!fields.length) return;
        const currentIndex = fields.indexOf(currentField);
        focusField(fields[(currentIndex + 1) % fields.length]);
    };

    const moveDown = () => {
        const fields = getFields();
        if (!fields.length) return;
        const currentRow = currentField?.closest('.item-row');
        if (!currentRow) return;
        const rowFields = Array.from(currentRow.querySelectorAll('input, textarea, select'));
        const currentColumn = rowFields.indexOf(currentField);
        const nextRow = currentRow.nextElementSibling;
        const target = nextRow?.matches('.item-row')
            ? Array.from(nextRow.querySelectorAll('input, textarea, select'))[currentColumn]
            : null;
        if (target && fields.includes(target)) focusField(target);
    };

    const moveReturn = () => {
        const currentRow = currentField?.closest('.item-row');
        const priceField = currentRow?.querySelector('input[type="number"]:not(.qty-box)');
        const quantityField = currentRow?.querySelector('input.qty-box');
        if (currentField === priceField) return focusField(quantityField);
        if (currentField === quantityField) return focusField(priceField);
    };

    const navigationActions = new Map([
        [shiftButton, moveForward],
        [downButton, moveDown],
        [returnButton, moveReturn]
    ]);
    let activeNavigationButton = null;
    const activateNavigation = button => {
        activateButton(button);
        activeNavigationButton = button;
    };

    shiftButton.addEventListener('click', () => {
        activateNavigation(shiftButton);
    });

    downButton.addEventListener('click', () => {
        activateNavigation(downButton);
    });

    returnButton.addEventListener('click', () => {
        activateNavigation(returnButton);
    });

    document.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !activeNavigationButton || !getFields().includes(event.target)) return;
        event.preventDefault();
        navigationActions.get(activeNavigationButton)();
    });
}

window.onload = function () {
    authManager.loadUserData();
    storeManager.initStoreManager();
    stockManager.ensureDefaultStock();
    loadDrafts();
    customerManager.renderCustomerSuggestions();
    cartManager.loadSavedCart();
    cartManager.render();
    inventoryPriceManager.renderProductSuggestions();
    inventoryPriceManager.renderStockFormSuggestions();
    stockManager.renderStockTable();
    setupNavigationControls();
    setupDeviceBackNavigation();

    window.addEventListener('beforeunload', event => {
        if (allowDeviceBackExit) return;
        if (!cartManager.cart.some(item => item.name !== 'Sample Product')) return;
        cartManager.persistCart();
        event.preventDefault();
        event.returnValue = 'Your active cart will be kept. Are you sure you want to leave?';
    });

    document.querySelectorAll('input[type=text], input[type=number]').forEach(el => el.oninput = () => cartManager.updateUI());
    document.getElementById('stockNameInput')?.addEventListener('input', event => {
        stockManager.fillSuggestedStockPrices();
        inventoryPriceManager.renderStockFormSuggestions(event.target.value);
    });
    document.getElementById('saleManualItemName')?.addEventListener('input', event => {
        inventoryPriceManager.renderProductSuggestions(event.target.value);
    });
    const bulkData = document.getElementById('bulkData');
    const bulkItemSuggestions = document.getElementById('bulkItemSuggestions');
    bulkData?.addEventListener('input', () => cartManager.renderBulkItemSuggestions());
    bulkItemSuggestions?.addEventListener('mousedown', event => event.preventDefault());
    bulkItemSuggestions?.addEventListener('click', event => {
        const button = event.target.closest('[data-item-name]');
        if (button) cartManager.selectBulkItemSuggestion(button.dataset.itemName);
    });
    bulkData?.addEventListener('keydown', event => {
        if (event.key !== 'ArrowDown') return;
        const firstSuggestion = bulkItemSuggestions?.querySelector('[data-item-name]');
        if (!firstSuggestion) return;
        event.preventDefault();
        firstSuggestion.focus();
    });
    document.getElementById('emailForm').addEventListener('submit', (e) => supportManager.handleEmailSubmit(e));
    document.getElementById('stockScanQuantityConfirm')?.addEventListener('click', () => stockManager.confirmCameraScanQuantity());
    document.getElementById('stockScanQuantityCancel')?.addEventListener('click', () => stockManager.cancelCameraScanQuantity());
    document.getElementById('stockScanQuantityInput')?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        stockManager.confirmCameraScanQuantity();
    });
    ['stockScanBarcodeInput', 'saleBarcodeInput', 'stockScannerManualInput'].forEach(id => {
        const input = document.getElementById(id);
        if (!input) return;
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            if (id === 'stockScanBarcodeInput') stockManager.addBarcodeToCart();
            if (id === 'saleBarcodeInput') stockManager.processBarcode(input.value, 'sale');
            if (id === 'stockScannerManualInput') stockManager.lookupBarcodeFromInput();
        });
    });
};

function setupDeviceBackNavigation() {
    if (!window.history || typeof window.history.pushState !== 'function') return;
    const guardedUrl = window.location.href;
    const pushBackGuard = () => window.history.pushState({ easyReceiptBackGuard: true }, '', guardedUrl);
    try { pushBackGuard(); } catch (error) { console.warn('Device back navigation guard unavailable:', error); return; }

    window.addEventListener('pageshow', () => { allowDeviceBackExit = false; });
    window.addEventListener('popstate', () => {
        if (allowDeviceBackExit) return;
        if (window.location.href !== guardedUrl) return;
        if (closeTopmostAppLayer()) {
            pushBackGuard();
            return;
        }

        const hasActiveCart = cartManager.cart.some(item => item.name !== 'Sample Product');
        const prompt = hasActiveCart
            ? 'You have an active sale. Save it and leave Easy Receipt?'
            : 'Exit Easy Receipt?';
        if (!window.confirm(prompt)) {
            pushBackGuard();
            return;
        }

        if (hasActiveCart) cartManager.persistCart();
        allowDeviceBackExit = true;
        window.setTimeout(() => { allowDeviceBackExit = false; }, 1000);
        window.history.back();
    });
}

function closeTopmostAppLayer() {
    const resumeModal = document.getElementById('autoResumeModal');
    if (resumeModal) { resumeModal.remove(); return true; }
    const customerScreen = document.getElementById('profileCustomerHistoryScreen');
    if (customerScreen && !customerScreen.hidden && document.getElementById('authModal').style.display === 'flex') {
        customerManager.toggleProfileCustomerHistory(document.querySelector('.account-customer-toggle'));
        return true;
    }

    const openModals = Array.from(document.querySelectorAll('.modal, .login-modal, .modal-overlay'))
        .filter(element => {
            const style = window.getComputedStyle(element);
            return style.display !== 'none' && style.visibility !== 'hidden' && !element.classList.contains('hidden');
        });
    if (openModals.length) {
        const modal = openModals[openModals.length - 1];
        switch (modal.id) {
            case 'viewsModal': closeViewsModal(); break;
            case 'stockScannerModal': window.stockManager?.closeScannerModal?.(); break;
            case 'saleWorkspaceModal': window.stockManager?.closeSaleWorkspace?.(); break;
            case 'shareOptionsModal': closeShareOptions(); break;
            case 'authModal': authManager.closeAuthModal(); break;
            case 'receiptEmailModal': closeReceiptEmail(); break;
            case 'receiptImageModal': modal.style.display = 'none'; break;
            case 'tempTextReceiptModal': window.closeTextReceipt?.(); break;
            case 'storeItemModal': window.closeStoreItemModal?.(); break;
            case 'phoneModal': modal.style.display = 'none'; break;
            case 'login': modal.style.display = 'none'; break;
            default: modal.style.display = 'none';
        }
        return true;
    }

    const supportPanel = document.getElementById('contactUsEmail');
    if (supportPanel && !supportPanel.classList.contains('hidden')) {
        supportPanel.classList.add('hidden');
        return true;
    }
    const dropdown = document.getElementById('dropdown');
    if (dropdown?.classList.contains('show')) {
        dropdown.classList.remove('show');
        return true;
    }
    return false;
}

function closeViewsModal() {
    if (!inventoryPriceManager.leavePriceManagementEdit()) return;
    // Automatically capture a draft backup if the cart has active rows before hiding the workspace view panel
    if (window.cartManager && window.cartManager.cart && window.cartManager.cart.length > 0) {
        const clientName = document.getElementById('client')?.value?.trim();
        // Only trigger auto-draft preserve if a client name has been designated
        if (clientName) {
            cartManager.saveCurrentDraft({ auto: true });
        }
    }
    document.getElementById('viewsModal').style.display = 'none';
}
function openProfileModal() { authManager.openAuthModal(); }

function handleMenuClick(actionType) { document.getElementById('dropdown').classList.remove('show'); openView(actionType); }
function toggleDropdown(e) { e.stopPropagation(); document.getElementById('dropdown').classList.toggle('show'); }

document.addEventListener('click', function (e) {
    const menuBtn = document.getElementById('menu-btn');
    const dropdown = document.getElementById('dropdown');
    if (menuBtn && dropdown && !menuBtn.contains(e.target)) dropdown.classList.remove('show');

    const nameMenu = document.getElementById('profileNameMenuPanel');
    const nameMenuButton = document.querySelector('.profile-menu-button');
    if (nameMenu && !nameMenu.contains(e.target) && !nameMenuButton?.contains(e.target)) nameMenu.classList.add('hidden');

    if (!e.target.classList.contains('modal')) return;
    const modalId = e.target.id;
    if (modalId === 'viewsModal') return closeViewsModal();
    if (modalId === 'stockScannerModal') return stockManager.closeScannerModal();
    if (modalId === 'saleWorkspaceModal') return stockManager.closeSaleWorkspace();
    if (modalId === 'shareOptionsModal') return closeShareOptions();
    if (modalId === 'authModal') return authManager.closeAuthModal();
    if (modalId === 'tempTextReceiptModal') return window.closeTextReceipt?.();
    if (modalId === 'receiptEmailModal') return closeReceiptEmail();
    e.target.style.display = 'none';
    e.target.classList.add('hidden');
});

function escapeDraftHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

const draftSelection = { active: new Set(), deleted: new Set() };
const draftSelectionMode = { active: false, deleted: false };
const draftListExpanded = { active: false, deleted: false };

function updateDraftSelectionControls() {
    ['draftsList', 'draftView'].forEach(id => {
        const container = document.getElementById(id);
        if (!container) return;
        ['active', 'deleted'].forEach(type => {
            const items = Array.from(container.querySelectorAll(`input[data-draft-selection="${type}"]`));
            items.forEach(item => { item.checked = draftSelection[type].has(item.value); });
            const selectAll = container.querySelector(`input[data-draft-select-all="${type}"]`);
            const button = container.querySelector(`button[data-draft-delete-selected="${type}"]`);
            const key = type === 'active' ? 'p3_pos_drafts' : 'p3_pos_deleted_drafts';
            const total = JSON.parse(localStorage.getItem(key) || '[]').length;
            const count = draftSelection[type].size;
            if (selectAll) {
                selectAll.checked = count > 0 && count === total;
                selectAll.indeterminate = count > 0 && count < total;
            }
            if (button) {
                button.disabled = count === 0;
                button.hidden = count === 0;
                button.textContent = type === 'active' ? `Move selected to bin (${count})` : `Delete selected permanently (${count})`;
            }
        });
    });
}

function toggleDraftActions(type, button) {
    const menu = button.parentElement.querySelector('.draft-more-menu');
    menu.hidden = !menu.hidden;
    button.setAttribute('aria-expanded', String(!menu.hidden));
}

function setDraftSelectionMode(type, enabled) {
    draftSelectionMode[type] = enabled;
    if (!enabled) draftSelection[type].clear();
    loadDrafts();
}

function toggleDraftListExpanded(type) {
    draftListExpanded[type] = !draftListExpanded[type];
    loadDrafts();
}

function selectDraft(type, input) {
    if (input.checked) draftSelection[type].add(input.value);
    else draftSelection[type].delete(input.value);
    updateDraftSelectionControls();
}

function selectAllDrafts(type, input) {
    const key = type === 'active' ? 'p3_pos_drafts' : 'p3_pos_deleted_drafts';
    const items = JSON.parse(localStorage.getItem(key) || '[]');
    items.forEach(item => {
        if (input.checked) draftSelection[type].add(String(item.id));
        else draftSelection[type].delete(String(item.id));
    });
    updateDraftSelectionControls();
}

function loadDrafts() {
    const container = document.getElementById('draftsList'), view = document.getElementById('draftView');
    const drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
    const deletedDrafts = JSON.parse(localStorage.getItem('p3_pos_deleted_drafts') || '[]');
    [['active', drafts], ['deleted', deletedDrafts]].forEach(([type, items]) => {
        const available = new Set(items.map(item => String(item.id)));
        draftSelection[type].forEach(id => { if (!available.has(id)) draftSelection[type].delete(id); });
    });
    const activeHtml = drafts.length ? (draftListExpanded.active ? drafts : drafts.slice(0, 5)).map(d => {
        const client = escapeDraftHtml(d.client || 'Guest');
        const checkbox = draftSelectionMode.active ? `<input type="checkbox" data-draft-selection="active" value="${escapeDraftHtml(d.id)}" onchange="selectDraft('active', this)" aria-label="Select draft for ${client}">` : '';
        return `<div class="draft-item${draftSelectionMode.active ? ' draft-item-selecting' : ''}" data-draft-type="active"><label class="draft-select-item">${checkbox}<span><b>${client}</b> (${escapeDraftHtml(d.timestamp)})</span></label><div class="draft-actions"><button type="button" class="draft-action-button" onclick="restoreDraft(${d.id})" title="Load draft" aria-label="Load draft for ${client}"><i class="fas fa-folder-open action-icon-primary"></i></button><button type="button" class="draft-action-button" onclick="openView('statements', ${d.id})" title="View drafted receipt" aria-label="View drafted receipt for ${client}"><i class="fas fa-file-invoice-dollar action-icon-primary"></i></button><button type="button" class="draft-action-button" onclick="deleteDraft(${d.id})" title="Move draft to recycle bin" aria-label="Delete draft for ${client}"><i class="fas fa-trash action-icon-danger"></i></button></div></div>`;
    }).join('') : '<p class="paragraph-small">No drafts available.</p>';
    const deletedHtml = deletedDrafts.length ? (draftListExpanded.deleted ? deletedDrafts : deletedDrafts.slice(0, 4)).map(d => {
        const client = escapeDraftHtml(d.client || 'Guest');
        const deletedAt = d.deletedAt ? escapeDraftHtml(new Date(d.deletedAt).toLocaleString()) : 'previously';
        const checkbox = draftSelectionMode.deleted ? `<input type="checkbox" data-draft-selection="deleted" value="${escapeDraftHtml(d.id)}" onchange="selectDraft('deleted', this)" aria-label="Select deleted draft for ${client}">` : '';
        return `<div class="draft-item${draftSelectionMode.deleted ? ' draft-item-selecting' : ''}" data-draft-type="deleted"><label class="draft-select-item">${checkbox}<span><b>${client}</b> (${escapeDraftHtml(d.timestamp)})<br><small>Deleted ${deletedAt}</small></span></label><div class="draft-actions"><button type="button" class="draft-action-button" onclick="restoreDeletedDraft(${d.id})" title="Restore draft" aria-label="Restore draft for ${client}"><i class="fas fa-rotate-left action-icon-primary"></i></button><button type="button" class="draft-action-button" onclick="permanentlyDeleteDraft(${d.id})" title="Permanently delete draft" aria-label="Permanently delete draft for ${client}"><i class="fas fa-trash action-icon-danger"></i></button></div></div>`;
    }).join('') : '<p class="paragraph-small">Recycle bin is empty.</p>';
    const controls = (type, count) => count ? `<div class="draft-section-controls"><div class="draft-more-actions"><button type="button" class="draft-more-button" onclick="toggleDraftActions('${type}', this)" aria-haspopup="true" aria-expanded="false">More actions <i class="fas fa-ellipsis-v" aria-hidden="true"></i></button><div class="draft-more-menu" hidden><button type="button" onclick="setDraftSelectionMode('${type}', ${!draftSelectionMode[type]})">${draftSelectionMode[type] ? 'Stop selecting' : type === 'active' ? 'Select drafts' : 'Select bin items'}</button></div></div>${draftSelectionMode[type] ? `<div class="draft-selection-toolbar"><label><input type="checkbox" data-draft-select-all="${type}" onchange="selectAllDrafts('${type}', this)" aria-label="Select all ${type === 'active' ? 'saved drafts' : 'recycle bin drafts'}"> Select all</label><button type="button" class="btn-danger" data-draft-delete-selected="${type}" onclick="deleteSelectedDrafts('${type}')" disabled hidden></button><button type="button" class="draft-selection-cancel" onclick="setDraftSelectionMode('${type}', false)">Cancel</button></div>` : ''}</div>` : '';
    const expansion = (type, count, limit) => count > limit ? `<button type="button" class="draft-show-all" onclick="toggleDraftListExpanded('${type}')" aria-expanded="${draftListExpanded[type]}">${draftListExpanded[type] ? 'Show fewer' : `Show all (${count})`}</button>` : '';
    const html = `<section class="draft-list-group"><h6 class="draft-list-heading">Saved Drafts</h6>${controls('active', drafts.length)}${activeHtml}${expansion('active', drafts.length, 5)}</section><section class="draft-list-group"><h6 class="draft-list-heading">Recycle Bin</h6>${controls('deleted', deletedDrafts.length)}${deletedHtml}${expansion('deleted', deletedDrafts.length, 4)}</section>`;
    if (container) container.innerHTML = html;
    if (view) view.innerHTML = html;
    updateDraftSelectionControls();
}

function deleteSelectedDrafts(type) {
    const key = type === 'active' ? 'p3_pos_drafts' : 'p3_pos_deleted_drafts';
    const items = JSON.parse(localStorage.getItem(key) || '[]');
    const selected = items.filter(item => draftSelection[type].has(String(item.id)));
    if (!selected.length) {
        loadDrafts();
        alert('The selected drafts are no longer available.');
        return;
    }
    const message = type === 'active'
        ? `Move ${selected.length} selected draft(s) to the recycle bin?`
        : `Permanently delete ${selected.length} selected draft(s)? This cannot be undone.`;
    if (!confirm(message)) return;

    if (type === 'active') {
        const deletedDrafts = JSON.parse(localStorage.getItem('p3_pos_deleted_drafts') || '[]');
        const deletedAt = new Date().toISOString();
        deletedDrafts.push(...selected.map(item => ({ ...item, deletedAt })));
        localStorage.setItem('p3_pos_deleted_drafts', JSON.stringify(deletedDrafts));
    }
    localStorage.setItem(key, JSON.stringify(items.filter(item => !draftSelection[type].has(String(item.id)))));
    draftSelection[type].clear();
    loadDrafts();
}

function restoreDraft(id) {
    let drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
    let target = drafts.find(x => x.id === id); if (!target) return;
    document.getElementById('storeSelect').value = target.store || storeManager.savedStores[0];
    document.getElementById('client').value = target.client || '';
    document.getElementById('tax').value = target.tax || '0.00';
    document.getElementById('discount').value = target.discount || '0.00';
    document.getElementById('paid').value = target.paid || '';
    document.getElementById('online').value = target.online || '';
    // A draft of a finished receipt brings its reference and QR back; any other draft must not inherit the previous receipt's.
    window.activeReceiptShareSnapshot = target.receipt?.payload
        ? { signature: target.receipt.signature, saved: true, published: !!target.receipt.published, payload: target.receipt.payload }
        : null;
    if (target.cart) cartManager.cart = target.cart; cartManager.render();
    if (window.activeReceiptShareSnapshot && !window.activeReceiptShareSnapshot.published) window.ensureReceiptPublished?.();
}

function deleteDraft(id) {
    const drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
    const draft = drafts.find(item => item.id === id);
    if (!draft || !confirm(`Move the draft for ${draft.client || 'Guest'} to the recycle bin?`)) return;

    const deletedDrafts = JSON.parse(localStorage.getItem('p3_pos_deleted_drafts') || '[]');
    deletedDrafts.push({ ...draft, deletedAt: new Date().toISOString() });
    localStorage.setItem('p3_pos_deleted_drafts', JSON.stringify(deletedDrafts));
    localStorage.setItem('p3_pos_drafts', JSON.stringify(drafts.filter(item => item.id !== id)));
    loadDrafts();
}

function restoreDeletedDraft(id) {
    const deletedDrafts = JSON.parse(localStorage.getItem('p3_pos_deleted_drafts') || '[]');
    const draft = deletedDrafts.find(item => item.id === id);
    if (!draft) return;

    const drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
    const restoredDraft = { ...draft };
    delete restoredDraft.deletedAt;
    drafts.push(restoredDraft);
    localStorage.setItem('p3_pos_drafts', JSON.stringify(drafts));
    localStorage.setItem('p3_pos_deleted_drafts', JSON.stringify(deletedDrafts.filter(item => item.id !== id)));
    loadDrafts();
}

function permanentlyDeleteDraft(id) {
    const deletedDrafts = JSON.parse(localStorage.getItem('p3_pos_deleted_drafts') || '[]');
    const draft = deletedDrafts.find(item => item.id === id);
    if (!draft || !confirm(`Permanently delete the draft for ${draft.client || 'Guest'}? This cannot be undone.`)) return;

    localStorage.setItem('p3_pos_deleted_drafts', JSON.stringify(deletedDrafts.filter(item => item.id !== id)));
    loadDrafts();
}

function buildStatementRows(draftId) {
    const statementView = document.getElementById('statementView');
    if (!statementView) return;
    const drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');
    if (draftId !== undefined) {
        const draft = drafts.find(item => String(item.id) === String(draftId));
        if (!draft) {
            statementView.innerHTML = '<p class="paragraph-small">This draft is no longer available.</p>';
            return;
        }

        const cart = Array.isArray(draft.cart) ? draft.cart : [];
        const subtotal = cart.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.qty) || 0), 0);
        const discount = subtotal * ((Number(draft.discount) || 0) / 100);
        const tax = (subtotal - discount) * ((Number(draft.tax) || 0) / 100);
        const total = subtotal - discount + tax;
        const paid = Number(draft.paid) || 0;
        const online = Number(draft.online) || 0;
        const due = total - paid - online;
        const receiptReference = draft.receipt?.payload?.id;
        const itemsHtml = cart.length ? cart.map(item => {
            const quantity = Number(item.qty) || 0;
            const price = Number(item.price) || 0;
            return `<tr><td class="left">${escapeDraftHtml(item.name || 'Item')}</td><td class="center">${quantity}</td><td class="right">R ${(price * quantity).toFixed(2)}</td></tr>`;
        }).join('') : '<tr><td colspan="3">No items in this draft.</td></tr>';

        statementView.innerHTML = `
            <div class="receipt-ui-container">
                <h2 class="receipt-store-name">${escapeDraftHtml(draft.store || 'My Store')}</h2>
                <div class="receipt-date">${escapeDraftHtml(draft.timestamp || '')}</div>
                ${receiptReference ? `<div class="receipt-date">Receipt: ${escapeDraftHtml(receiptReference)}</div>` : ''}
                <div class="receipt-divider"></div>
                <div class="receipt-client-line"><b>Customer:</b> ${escapeDraftHtml(draft.client || 'Guest')}</div>
                <table class="receipt-table">
                    <thead><tr><th class="left">Item</th><th class="center">Qty</th><th class="right">Amount</th></tr></thead>
                    <tbody>${itemsHtml}</tbody>
                </table>
                <div class="receipt-summary-row"><span>Subtotal</span><span>R ${subtotal.toFixed(2)}</span></div>
                ${discount ? `<div class="receipt-summary-row discount"><span>Discount</span><span>- R ${discount.toFixed(2)}</span></div>` : ''}
                ${tax ? `<div class="receipt-summary-row"><span>Tax</span><span>R ${tax.toFixed(2)}</span></div>` : ''}
                <div class="receipt-total-row"><span>Total</span><span>R ${total.toFixed(2)}</span></div>
                <div class="receipt-divider"></div>
                <div class="receipt-summary-row"><span>Paid</span><span>R ${(paid + online).toFixed(2)}</span></div>
                <div class="receipt-summary-row"><span>${due > 0 ? 'Amount due' : 'Change'}</span><span>R ${Math.abs(due).toFixed(2)}</span></div>
            </div>
            <div class="draft-actions">
                <button type="button" class="btn-primary" onclick="downloadDraftReceipt(${draft.id})"><i class="fas fa-download"></i> Download receipt</button>
                <button type="button" class="btn-secondary" onclick="shareDraftReceipt(${draft.id})"><i class="fas fa-share-alt"></i> Share receipt</button>
            </div>`;
        return;
    }

    const snapshots = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
    const rows = [...drafts.map(item => ({ ...item, type: 'draft' })), ...snapshots.map(item => ({ ...item, type: 'snap' }))]
        .sort((a, b) => (b.id || 0) - (a.id || 0));
    if (!rows.length) {
        statementView.innerHTML = '<p class="paragraph-small">No entries discovered.</p>';
        return;
    }
    statementView.innerHTML = `<div class="modal-scroll"><table class="receipt-table"><thead><tr><th>Date</th><th>Customer / Store</th><th>Items</th><th class="right">Paid</th></tr></thead><tbody>${rows.map(item => {
        const cart = item.cart || item.cartSnapshot || [];
        const itemsHtml = cart.length
            ? cart.map(cartItem => `${escapeDraftHtml(cartItem.name || 'Item')} (x${Number(cartItem.qty) || 0}) @ R${(Number(cartItem.price) || 0).toFixed(2)}`).join('<br>')
            : 'No product listings';
        const paid = Number(item.paid ?? item.total) || 0;
        return `<tr><td>${escapeDraftHtml(item.timestamp || '')}</td><td><b>${escapeDraftHtml(item.client || 'N/A')}</b><br><small>Store: ${escapeDraftHtml(item.store || 'N/A')}</small></td><td>${itemsHtml}</td><td class="right">R ${paid.toFixed(2)}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}

function getDraftReceiptForAction(id) {
    const draft = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]')
        .find(item => String(item.id) === String(id));
    const receipt = document.querySelector('#statementView .receipt-ui-container');
    if (!draft || !receipt) {
        alert('Open the saved draft receipt before using this action.');
        return null;
    }
    return { draft, receipt };
}

function getDraftReceiptShareText(draft) {
    const cart = Array.isArray(draft.cart) ? draft.cart : [];
    const subtotal = cart.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.qty) || 0), 0);
    const discount = subtotal * ((Number(draft.discount) || 0) / 100);
    const tax = (subtotal - discount) * ((Number(draft.tax) || 0) / 100);
    const total = subtotal - discount + tax;
    const paid = (Number(draft.paid) || 0) + (Number(draft.online) || 0);
    const items = cart.map(item => `- ${item.name || 'Item'} x${Number(item.qty) || 0}: R ${((Number(item.price) || 0) * (Number(item.qty) || 0)).toFixed(2)}`).join('\n');
    return `Receipt from ${draft.store || 'My Store'}\nCustomer: ${draft.client || 'Guest'}\n${draft.timestamp || ''}\n\n${items || 'No items in this draft.'}\n\nTotal: R ${total.toFixed(2)}\nPaid: R ${paid.toFixed(2)}\n${total > paid ? `Amount due: R ${(total - paid).toFixed(2)}` : `Change: R ${(paid - total).toFixed(2)}`}`;
}

window.downloadDraftReceipt = async function(id) {
    const receiptData = getDraftReceiptForAction(id);
    if (!receiptData) return;
    if (!window.html2canvas) return alert('Receipt download is unavailable because the image service did not load.');
    try {
        const canvas = await html2canvas(receiptData.receipt, { scale: 3, backgroundColor: '#ffffff' });
        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/png');
        link.download = `receipt-${receiptData.draft.receipt?.payload?.id || receiptData.draft.id}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
    } catch (error) {
        console.error('Draft receipt download failed:', error);
        alert('Could not download the draft receipt. Please try again.');
    }
};

window.shareDraftReceipt = async function(id) {
    const receiptData = getDraftReceiptForAction(id);
    if (!receiptData) return;
    const text = getDraftReceiptShareText(receiptData.draft);
    try {
        if (window.html2canvas && navigator.share) {
            const canvas = await html2canvas(receiptData.receipt, { scale: 3, backgroundColor: '#ffffff' });
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            if (!blob) throw new Error('Could not create receipt image.');
            const file = new File([blob], `receipt-${receiptData.draft.receipt?.payload?.id || receiptData.draft.id}.png`, { type: 'image/png' });
            if (!navigator.canShare || navigator.canShare({ files: [file] })) {
                await navigator.share({ title: 'Receipt', text, files: [file] });
                return;
            }
        }
        if (navigator.share) {
            await navigator.share({ title: 'Receipt', text });
            return;
        }
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
    } catch (error) {
        if (error.name !== 'AbortError') {
            console.error('Draft receipt sharing failed:', error);
            alert('Could not share the draft receipt. Please try again.');
        }
    }
};

function normalizeReceiptRef(value) {
    return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function runReferenceSearch() {
    renderSavedReceipts();
    document.getElementById('view-savedReceipts')?.scrollIntoView?.({ block: 'start' });
}

document.addEventListener('click', event => {
    if (event.target.closest('#referenceSearchBtn')) runReferenceSearch();
    if (event.target.closest('#referenceSearchClear')) {
        const input = document.getElementById('referenceSearchInput');
        if (input) { input.value = ''; input.focus(); }
        renderSavedReceipts();
    }
});
document.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.id === 'referenceSearchInput') { event.preventDefault(); runReferenceSearch(); }
});
document.addEventListener('input', event => {
    if (event.target.id === 'referenceSearchInput') renderSavedReceipts();
});

function renderSavedReceipts() {
    const view = document.getElementById('savedReceiptView'), allSnaps = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
    if (!view) return;
    const rawQuery = document.getElementById('referenceSearchInput')?.value.trim() || '';
    const query = normalizeReceiptRef(rawQuery);
    // Matches the full or partial reference, with or without the dash, and the legacy ER-id form.
    const snaps = query ? allSnaps.filter(s => normalizeReceiptRef(s.receiptRef || `ER-${s.id}`).includes(query)) : allSnaps;
    const info = document.getElementById('referenceSearchInfo');
    if (info) info.textContent = query ? `${snaps.length} receipt${snaps.length === 1 ? '' : 's'} found for "${rawQuery}"` : '';
    const emptyMessage = query
        ? `<div class="saved-receipt-empty"><i class="fas fa-receipt"></i><p>No receipt found for reference "${escapeDraftHtml(rawQuery)}".</p><span>Check the reference number and try again.</span></div>`
        : '<div class="saved-receipt-empty"><i class="fas fa-receipt"></i><p>No saved receipts found.</p><span>Saved receipt snapshots will appear here.</span></div>';
    view.innerHTML = snaps.length ? snaps.slice().reverse().map(s => {
        const items = s.cartSnapshot || [];
        const itemsEncoded = encodeURIComponent(JSON.stringify(items));
        const safeStore = String(s.store || 'Store').replace(/'/g, "\\'");
        const safeClient = String(s.client || 'Guest').replace(/'/g, "\\'");
        const itemCount = items.reduce((count, item) => count + (parseInt(item.qty, 10) || 0), 0);
        const preview = s.image
            ? `<img class="saved-receipt-thumb" src="${s.image}" alt="Receipt preview for ${safeClient}">`
            : `<div class="saved-receipt-thumb saved-receipt-thumb-empty"><i class="fas fa-receipt"></i><span>Preview unavailable</span></div>`;
        return `<article class="saved-receipt-card">
            <div class="saved-receipt-info">
                <div class="saved-receipt-heading"><span class="saved-receipt-badge"><i class="fas fa-check"></i> Saved</span><time>${s.timestamp || ''}</time></div>
                <h4>${safeClient}</h4>
                <p class="saved-receipt-store"><i class="fas fa-store"></i> ${safeStore}</p>
                <div class="saved-receipt-meta"><span>${itemCount} item${itemCount === 1 ? '' : 's'} · Ref ${escapeDraftHtml(s.receiptRef || `ER-${s.id}`)}</span><strong>R ${parseFloat(s.total || 0).toFixed(2)}</strong></div>
                <div class="saved-receipt-actions">
                    <button class="btn-primary" onclick="customerManager.viewTextReceipt('${safeStore}', '${String(s.timestamp || '').replace(/'/g, "\\'")}', '${safeClient}', ${parseFloat(s.total || 0)}, ${parseFloat(s.paid || 0)}, '${itemsEncoded}', '${s.receiptRef || `ER-${s.id}`}')"><i class="fas fa-eye"></i> View</button>
                    <button class="btn-share" onclick="downloadSavedReceipt(${s.id})"><i class="fas fa-download"></i> Download</button>
                </div>
            </div>
            <button class="saved-receipt-preview" type="button" onclick="showSavedReceipt(${s.id})" title="Open receipt preview">${preview}</button>
        </article>`;
    }).join('') : emptyMessage;
}

function renderDownloadedReceipts() {
    const container = document.getElementById('downloadView');
    if (!container) return;
    const snapshots = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]');
    const imageReceipts = snapshots.filter(snapshot => snapshot.image);
    if (!imageReceipts.length) {
        container.innerHTML = '<div class="empty-state"><i class="fas fa-image"></i><p>No saved receipt images yet.<br>Use the <b>Save Snap</b> button to save a receipt image here.</p></div>';
        return;
    }
    container.innerHTML = imageReceipts.slice().reverse().map(snapshot => `
        <article class="downloaded-item">
            <img src="${snapshot.image}" alt="Receipt for ${snapshot.client || 'Guest'}" onclick="viewReceiptImage(${snapshot.id})" title="Click to view full size">
            <div class="downloaded-item-info">
                <b>${snapshot.client || 'Guest'}</b>
                <p>${snapshot.store || 'Store'}</p>
                <p>${snapshot.timestamp || ''}</p>
                <strong>R ${parseFloat(snapshot.total || 0).toFixed(2)}</strong>
            </div>
            <div class="downloaded-item-actions">
                <button type="button" class="btn-primary" onclick="viewReceiptImage(${snapshot.id})"><i class="fas fa-eye"></i> View</button>
                <button type="button" class="btn-share" onclick="downloadSavedReceipt(${snapshot.id})"><i class="fas fa-download"></i> Download</button>
                <button type="button" class="btn-danger" onclick="deleteDownloadedReceipt(${snapshot.id})"><i class="fas fa-trash-alt"></i> Delete</button>
            </div>
        </article>`).join('');
}

window.viewReceiptImage = function(id) {
    const snapshot = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]').find(item => String(item.id) === String(id));
    if (!snapshot || !snapshot.image) return alert('This receipt has no saved image.');
    const modal = document.getElementById('receiptImageModal');
    const image = document.getElementById('receiptImageView');
    if (!modal || !image) return;
    image.src = snapshot.image;
    modal.dataset.snapshotId = id;
    modal.style.display = 'flex';
};

window.deleteDownloadedReceipt = function(id) {
    if (!confirm('Delete this saved receipt image?')) return;
    const snapshots = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]')
        .filter(snapshot => String(snapshot.id) !== String(id));
    localStorage.setItem('p3_pos_snapshots', JSON.stringify(snapshots));
    renderDownloadedReceipts();
    renderSavedReceipts();
};

window.showSavedReceipt = function(id) {
    const snapshot = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]').find(item => item.id === id);
    if (!snapshot || !snapshot.image) return alert('This older receipt has no saved preview.');
    const modal = document.getElementById('receiptImageModal');
    const image = document.getElementById('receiptImageView');
    if (!modal || !image) return;
    image.src = snapshot.image;
    modal.dataset.snapshotId = id;
    modal.style.display = 'flex';
};

window.downloadSavedReceipt = function(id) {
    const snapshot = JSON.parse(localStorage.getItem('p3_pos_snapshots') || '[]').find(item => item.id === id);
    if (!snapshot || !snapshot.image) return alert('This older receipt has no saved image to download.');
    const link = document.createElement('a');
    link.href = snapshot.image;
    link.download = `receipt-${id}.png`;
    document.body.appendChild(link);
    link.click();
    link.remove();
};

window.downloadReceipt = async function() {
    const receipt = document.getElementById('receipt-box');
    if (!receipt) return alert('No receipt is available to download.');
    if (!window.html2canvas) return alert('Receipt download is unavailable because the image service did not load.');
    try {
        const canvas = await html2canvas(receipt, { scale: 3, backgroundColor: '#ffffff' });
        const link = document.createElement('a');
        link.href = canvas.toDataURL('image/png');
        link.download = `receipt-${Date.now()}.png`;
        document.body.appendChild(link);
        link.click();
        link.remove();
    } catch (error) {
        console.error('Receipt download failed:', error);
        alert('Could not download the receipt. Please try again.');
    }
};

window.printReceiptOnly = function() {
    const originalReceipt = document.getElementById('receipt-box');
    if (!originalReceipt) return alert("Receipt details are empty.");

    const receiptClone = originalReceipt.cloneNode(true);
    const originalQrCanvas = document.querySelector('#qr-place canvas');
    let qrImageUrl = '';
    if (originalQrCanvas) {
        try { qrImageUrl = originalQrCanvas.toDataURL('image/png'); } catch(e) { console.warn(e); }
    }
    if (qrImageUrl) {
        const cloneQrContainer = receiptClone.querySelector('#qr-place');
        if (cloneQrContainer) {
            while (cloneQrContainer.firstChild) cloneQrContainer.removeChild(cloneQrContainer.firstChild);
            const qrImg = document.createElement('img');
            qrImg.src = qrImageUrl;
            qrImg.style.width = '90px'; qrImg.style.height = '90px';
            qrImg.style.display = 'block'; qrImg.style.margin = '0 auto';
            cloneQrContainer.appendChild(qrImg);
        }
    }
    
    let styleContent = '';
    document.querySelectorAll('style').forEach(s => { if (s.innerHTML) styleContent += s.innerHTML; });
    const printSpecificCSS = `@media print { body { background: white; margin: 0; display: flex; justify-content: center; } #print-receipt-wrapper { width: 100%; max-width: 400px; } button, .no-print { display: none !important; } } #receipt-box { padding: 20px; background: white; font-family: monospace; }`;
    const printHtml = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Print</title><style>${styleContent} ${printSpecificCSS}</style><style>body > *:not(#print-receipt-wrapper) { display: none; } #print-receipt-wrapper { display: block; }</style></head><body><div id="print-receipt-wrapper">${receiptClone.outerHTML}</div><script>window.onload = function() { setTimeout(function() { window.print(); window.close(); }, 250); };<\/script></body></html>`;
    const printWindow = window.open('', '_blank', 'width=450,height=650');
    if (!printWindow) return alert("Please enable pop-up permissions to print.");
    printWindow.document.write(printHtml);
    printWindow.document.close();
};

// WhatsApp Sharing using text formatting to keep operations efficient
window.shareToWhatsApp = function() {
    const totals = cartManager.calculateTotals();
    const client = document.getElementById('client').value || 'Customer';
    const store = document.getElementById('storeSelect').value;
    
    let text = `*${store} - Receipt Transaction*\n`;
    text += `Date: ${new Date().toLocaleString()}\n`;
    text += `Client: ${client}\n`;
    text += `---------------------------\n`;
    cartManager.cart.forEach(i => {
        text += `• ${i.name} (x${i.qty}) - R ${(parseFloat(i.price) * i.qty).toFixed(2)}\n`;
    });
    text += `---------------------------\n`;
    text += `*TOTAL BILL:* R ${totals.total.toFixed(2)}\n`;
    text += `*AMOUNT PAID:* R ${totals.totalPaid.toFixed(2)}\n`;
    if (totals.change >= 0) text += `*CHANGE/DEPOSIT:* R ${totals.change.toFixed(2)}\n`;
    else text += `*AMOUNT DUE:* R ${Math.abs(totals.change).toFixed(2)}\n`;
    
    const selectedCustomerId = document.getElementById('customerSelect')?.value;
    const customerName = document.getElementById('client')?.value.trim() || '';
    const customers = typeof customerManager !== 'undefined' ? customerManager.getSavedCustomers() : [];
    const customer = customers.find(item => String(item.id) === selectedCustomerId)
        || customers.find(item => item.name.toLowerCase() === customerName.toLowerCase());
    const phone = (customer?.phone || document.getElementById('customerPhone')?.value || '').replace(/[^\d]/g, '');

    if (!phone) {
        return alert('Save a customer phone number with the international country code before sharing on WhatsApp.');
    }
    if (phone.length < 8 || phone.length > 15) {
        return alert('Enter a valid customer phone number with the international country code.');
    }

    window.open(`https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(text)}`, '_blank', 'noopener');
};


function openView(type, draftId) {
    const modal = document.getElementById('viewsModal');
    if (type !== 'priceMgmt' && !inventoryPriceManager.leavePriceManagementEdit()) return;
    document.querySelectorAll('#viewsModal .view-panel').forEach(v => v.classList.remove('active'));
    
    const panel = document.getElementById('view-' + type);
    if(panel) panel.classList.add('active');

    if (type === 'profile') {
        const saved = authManager.getStoredProfile();
        const profileView = document.getElementById('profileView');
        if (profileView) {
            profileView.replaceChildren();
            if (saved && saved.name && saved.email) {
                const details = document.createElement('div');
                details.className = 'profile-profile-line';
                [['Name', saved.name], ['Email', saved.email], ['Provider', saved.provider || 'manual']].forEach(([label, value]) => {
                    const row = document.createElement('p');
                    const heading = document.createElement('b');
                    heading.textContent = `${label}: `;
                    row.append(heading, document.createTextNode(String(value)));
                    details.appendChild(row);
                });
                profileView.appendChild(details);
            } else {
                const empty = document.createElement('p');
                empty.className = 'paragraph-small';
                empty.textContent = 'No profile saved yet.';
                profileView.appendChild(empty);
            }
        }
    }
    if (type === 'statements') buildStatementRows(draftId);
    if (type === 'drafts') loadDrafts();
    if (type === 'downloads') renderDownloadedReceipts();
    if (type === 'savedReceipts') renderSavedReceipts();
    if (type === 'customers') customerManager.renderCustomersList();
    if (type === 'priceMgmt') inventoryPriceManager.renderPriceManagementTable();
    if (type === 'ordering') renderOrderingItems();
    if (type === 'stock') stockManager.renderStockTable();
    modal.style.display = 'flex';
}

const orderingSelection = new Map();

function formatOrderItemsForText(items) {
    return items.map(item => {
        const name = String(item.name || '').trim();
        if (!name) return '';
        const quantity = Math.max(1, parseInt(item.qty, 10) || 1);
        return `${name} ${quantity}`;
    }).filter(Boolean).join('\n');
}

function getSelectedOrderingItems() {
    const prices = inventoryPriceManager.getAutoPrices();
    return Array.from(orderingSelection, ([key, qty]) => {
        const item = prices[key];
        return item ? { key, name: item.originalName, qty, price: Number(item.price) || 0 } : null;
    }).filter(Boolean);
}

function updateOrderingSelectionUI() {
    const actions = document.getElementById('orderingSelectionActions');
    const count = document.getElementById('orderingSelectionCount');
    if (!actions || !count) return;
    count.textContent = `${orderingSelection.size} selected`;
    actions.hidden = orderingSelection.size === 0;
}

function renderOrderingItems(searchTerm) {
    const container = document.getElementById('orderingItems');
    if (!container) return;
    const query = (searchTerm ?? document.getElementById('orderingSearchInput')?.value ?? '').trim().toLowerCase();
    const prices = inventoryPriceManager.getAutoPrices();
    const uniqueNames = new Set();
    const items = Object.keys(prices)
        .map(key => ({ key, ...prices[key] }))
        .filter(item => {
            const name = String(item.originalName || '').trim().toLowerCase();
            if (!name || uniqueNames.has(name)) return false;
            uniqueNames.add(name);
            return !query || name.includes(query);
        })
        .sort((first, second) => first.originalName.localeCompare(second.originalName));
    if (!items.length) {
        container.innerHTML = '<p class="text-muted">No ordering items found.</p>';
        updateOrderingSelectionUI();
        return;
    }
    container.innerHTML = items.map(item => `
        <div class="ordering-item" data-order-key="${cartManager.escapeHtml(item.key)}">
            <label class="ordering-item-name">
                <input type="checkbox" class="ordering-item-select" aria-label="Select ${cartManager.escapeHtml(item.originalName)}" ${orderingSelection.has(item.key) ? 'checked' : ''}>
                <span>${cartManager.escapeHtml(formatItemName(item.originalName))}</span>
            </label>
            <span class="ordering-item-price">R ${Number(item.price || 0).toFixed(2)}</span>
            <label class="ordering-item-quantity">Qty<input type="number" class="ordering-item-qty" min="1" step="1" value="${orderingSelection.get(item.key) || 1}" aria-label="Quantity for ${cartManager.escapeHtml(item.originalName)}"></label>
        </div>`).join('');
    container.querySelectorAll('.ordering-item').forEach(row => {
        const key = row.dataset.orderKey;
        const checkbox = row.querySelector('.ordering-item-select');
        const quantity = row.querySelector('.ordering-item-qty');
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) orderingSelection.set(key, Math.max(1, parseInt(quantity.value, 10) || 1));
            else orderingSelection.delete(key);
            updateOrderingSelectionUI();
        });
        quantity.addEventListener('change', () => {
            quantity.value = String(Math.max(1, parseInt(quantity.value, 10) || 1));
            if (checkbox.checked) orderingSelection.set(key, Number(quantity.value));
        });
    });
    updateOrderingSelectionUI();
}

window.searchOrderingItems = function() {
    renderOrderingItems();
};

window.copySelectedOrderingItems = async function() {
    const text = formatOrderItemsForText(getSelectedOrderingItems());
    if (!text) return alert('Select at least one ordering item first.');
    try {
        await navigator.clipboard.writeText(text);
        alert('Selected ordering items copied.');
    } catch (error) {
        window.prompt('Copy the selected ordering items:', text);
    }
};

window.shareSelectedOrderingItems = async function() {
    const text = formatOrderItemsForText(getSelectedOrderingItems());
    if (!text) return alert('Select at least one ordering item first.');
    if (navigator.share) {
        try {
            await navigator.share({ title: 'Selected ordering items', text });
            return;
        } catch (error) {
            if (error.name === 'AbortError') return;
        }
    }
    try {
        await navigator.clipboard.writeText(text);
        alert('Selected items copied. Paste them into your preferred app.');
    } catch (error) {
        window.prompt('Copy the selected ordering items:', text);
    }
};

window.finishOrdering = function() {
    const selected = getSelectedOrderingItems();
    if (!selected.length) return alert('Select at least one item for the cart.');
    selected.forEach(item => {
        const matches = cartManager.cart.filter(cartItem => String(cartItem.name || '').trim().toLowerCase() === item.name.trim().toLowerCase());
        if (matches.length) {
            const keep = matches[0];
            keep.qty = matches.reduce((total, cartItem) => total + Math.max(1, parseInt(cartItem.qty, 10) || 1), item.qty);
            if (!Number(keep.price)) keep.price = item.price;
            cartManager.cart = cartManager.cart.filter(cartItem => !matches.includes(cartItem) || cartItem === keep);
        } else {
            cartManager.cart.push({ id: Math.floor(Date.now() + Math.random() * 1000), name: item.name, price: item.price, qty: item.qty });
        }
    });
    orderingSelection.clear();
    cartManager.render();
    closeViewsModal();
};
// ─── AUTO-RESUME DETECTOR FOR RETURNING CUSTOMERS ───────────────────────────

document.addEventListener('DOMContentLoaded', () => {
    const routeParams = new URLSearchParams(window.location.search);
    const requestedView = routeParams.get('mainView');
    const supportedViews = new Set(['savedReceipts', 'ordering', 'downloads', 'statements', 'customers']);
    let handledCreditRoute = false;
    if (supportedViews.has(requestedView)) {
        openView(requestedView);
        handledCreditRoute = true;
    } else if (routeParams.get('addStock') === '1') {
        if (typeof window.openStoreItemModal === 'function') window.openStoreItemModal();
        else if (typeof stockManager !== 'undefined') {
            openView('stock');
            stockManager.openStockItemForm();
        }
        handledCreditRoute = true;
    }
    if (handledCreditRoute) window.history.replaceState(null, '', window.location.pathname + window.location.hash);

    const orderingSearchInput = document.getElementById('orderingSearchInput');
    if (orderingSearchInput) orderingSearchInput.addEventListener('input', () => renderOrderingItems());
    const clientInput = document.getElementById('client');
    if (!clientInput) return;

    // Listen for when a customer name is filled, selected from datalist, or loses focus
    ['input', 'change', 'blur'].forEach(eventType => {
        clientInput.addEventListener(eventType, () => {
            const currentName = clientInput.value.trim();
            if (!currentName) return;

            // Fetch active drafts from storage directory
            const drafts = JSON.parse(localStorage.getItem('p3_pos_drafts') || '[]');

            // Find the most recent draft matching this customer (case-insensitive)
            const matchingDraft = drafts.slice().reverse().find(d => d.client && d.client.toLowerCase() === currentName.toLowerCase());

            // If a draft is found, and it's not already loaded in the active cart workspace
            if (matchingDraft && (!window.cartManager.cart.length || window.cartManager.cart[0].name === 'Sample Product')) {
                // Prevent duplicate popups if one is already visible on screen
                if (document.getElementById('autoResumeModal')) return;

                showResumePopup(matchingDraft);
            }
        });
    });
});

// Structural popup generator (uses standard window overlay styles to keep design pristine)
function showResumePopup(draft) {
    const overlay = document.createElement('div');
    overlay.id = 'autoResumeModal';
    overlay.style.cssText = `
        position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
        background: rgba(15, 23, 42, 0.6); display: flex; justify-content: center;
        align-items: center; z-index: 999999; backdrop-filter: blur(2px);
    `;

    // Map out item summary context strings for glance checking
    const itemsSummary = d => d.cart ? d.cart.map(i => `${i.name} (x${i.qty})`).join(', ') : 'Empty Cart';

    overlay.innerHTML = `
        <div style="background: white; padding: 24px; border-radius: 16px; width: 90%; max-width: 400px; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.1); font-family: sans-serif;">
            <div style="text-align: center; margin-bottom: 16px;">
                <i class="fas fa-clock-rotate-left" style="font-size: 32px; color: #f97316;"></i>
            </div>
            <h3 style="text-align: center; margin: 0 0 8px 0; color: #1e293b; font-size: 18px;">Pending Draft Detected</h3>
            <p style="text-align: center; font-size: 13.5px; color: #64748b; margin: 0 0 16px 0;">
                We found a saved transaction record for <b>${draft.client}</b> from ${draft.timestamp}.
            </p>
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 10px; border-radius: 8px; font-size: 12.5px; color: #334155; max-height: 80px; overflow-y: auto; margin-bottom: 20px; font-family: monospace;">
                <strong>Items:</strong> ${itemsSummary(draft)}
            </div>
            <div style="display: flex; gap: 10px;">
                <button id="resumeDeclineBtn" style="flex: 1; padding: 10px; border-radius: 8px; background: #e2e8f0; color: #475569; font-weight: 600; border: none; cursor: pointer; font-size: 13.5px;">
                    Start New
                </button>
                <button id="resumeConfirmBtn" style="flex: 1; padding: 10px; border-radius: 8px; background: #16a34a; color: white; font-weight: 600; border: none; cursor: pointer; font-size: 13.5px; display: flex; align-items: center; justify-content: center; gap: 6px;">
                    <i class="fas fa-play"></i> Continue
                </button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    // Event Action Trigger: Continue Session Button
    document.getElementById('resumeConfirmBtn').addEventListener('click', () => {
        if (window.restoreDraft) {
            window.restoreDraft(draft.id);
        }
        overlay.remove();
    });

    // Event Action Trigger: Decline / Start New Button
    document.getElementById('resumeDeclineBtn').addEventListener('click', () => {
        overlay.remove();
    });
}
// ─── STANDALONE RECEIPT, PRINT & SHARE LOGIC ──────────────────

/**
 * Executes direct receipt printing with print-specific styling
 */
window.printReceiptOnly = function() {
    const originalReceipt = document.getElementById('receipt-box');
    if (!originalReceipt) return alert("No active receipt found to print.");

    const receiptClone = originalReceipt.cloneNode(true);
    const originalQrCanvas = document.querySelector('#qr-place canvas');
    
    let qrImageUrl = '';
    if (originalQrCanvas) {
        try { qrImageUrl = originalQrCanvas.toDataURL('image/png'); } catch(e) { console.warn(e); }
    }
    
    if (qrImageUrl) {
        const cloneQrContainer = receiptClone.querySelector('#qr-place');
        if (cloneQrContainer) {
            cloneQrContainer.innerHTML = `<img src="${qrImageUrl}" style="width:90px; height:90px; display:block; margin:0 auto;" />`;
        }
    }

    const printSpecificCSS = `
        @media print { 
            body { background: white; margin: 0; display: flex; justify-content: center; } 
            #print-receipt-wrapper { width: 100%; max-width: 400px; } 
            button, .no-print, .sticky-bottom-nav { display: none !important; } 
        } 
        #receipt-box { padding: 20px; background: white; font-family: monospace; }
    `;

    const printHtml = `
        <!DOCTYPE html>
        <html>
            <head>
                <meta charset="UTF-8">
                <title>Print Receipt</title>
                <base href="${location.href}">
                <link rel="stylesheet" href="styles.css">
                <style>${printSpecificCSS}</style>
            </head>
            <body>
                <div id="print-receipt-wrapper">${receiptClone.outerHTML}</div>
                <script>
                    window.onload = function() { 
                        setTimeout(function() { window.print(); window.close(); }, 250); 
                    };
                <\/script>
            </body>
        </html>`;

    const printWindow = window.open('', '_blank', 'width=450,height=650');
    if (!printWindow) return alert("Please allow pop-ups to print the receipt.");
    printWindow.document.write(printHtml);
    printWindow.document.close();
};

/**
 * Triggers WhatsApp share with formatted receipt text
 */
window.saveReceiptCustomerContact = function(field, value) {
    if (!['email', 'phone'].includes(field) || !window.customerManager) return false;
    const select = document.getElementById('customerSelect');
    const customerName = document.getElementById('client')?.value.trim() || '';
    const customers = customerManager.getSavedCustomers();
    let customer = customers.find(item => String(item.id) === String(select?.value))
        || customers.find(item => item.name.toLowerCase() === customerName.toLowerCase());
    if (!customer && customerName) {
        customer = { id: Date.now(), name: customerName, email: '', phone: '', due: 0, deposit: 0, history: [] };
        customers.push(customer);
    }
    if (!customer) return false;
    customer[field] = value;
    customerManager.setSavedCustomers(customers);
    document.getElementById('customerEmail').value = customer.email || '';
    document.getElementById('customerPhone').value = customer.phone || '';
    if (select) {
        customerManager.renderCustomerSuggestions();
        select.value = String(customer.id);
    }
    customerManager.renderSelectedCustomerBalance(customer);
    customerManager.renderCustomersList();
    return true;
};

window.shareReceiptAction = function() {
    if (!window.cartManager || window.cartManager.cart.length === 0) {
        return alert("Cart is empty! Add items before sharing.");
    }
    const totals = cartManager.calculateTotals();
    const client = document.getElementById('client')?.value || 'Customer';
    const store = document.getElementById('storeSelect')?.value || 'Easy Receipt';

    const receiptPayload = window.getReceiptSharePayload();
    let text = `*${store} - Official Receipt*\n`;
    text += `Receipt Ref: ${receiptPayload.id}\n`;
    text += `Date: ${new Date().toLocaleString()}\n`;
    text += `Client: ${client}\n`;
    text += `---------------------------\n`;
    
    cartManager.cart.forEach(i => {
        text += `• ${i.name} (x${i.qty}) - R ${(parseFloat(i.price) * i.qty).toFixed(2)}\n`;
    });
    
    text += `---------------------------\n`;
    text += `*TOTAL BILL:* R ${totals.total.toFixed(2)}\n`;
    text += `*PAID:* R ${totals.totalPaid.toFixed(2)}\n`;
    
    if (totals.change >= 0) {
        text += `*CHANGE:* R ${totals.change.toFixed(2)}\n`;
    } else {
        text += `*AMOUNT DUE:* R ${Math.abs(totals.change).toFixed(2)}\n`;
    }
    const shareLink = window.getReceiptShareLink();
    if (shareLink) text += `\nView receipt: ${shareLink}`;

    const customerName = document.getElementById('client')?.value.trim() || '';
    const selectedId = document.getElementById('customerSelect')?.value;
    const savedCustomer = customerManager.getSavedCustomers().find(item => String(item.id) === String(selectedId))
        || customerManager.getSavedCustomers().find(item => item.name.toLowerCase() === customerName.toLowerCase());
    let rawPhone = document.getElementById('customerPhone')?.value.trim() || savedCustomer?.phone || '';
    let phone = rawPhone.replace(/\D/g, '');
    if (phone.length < 8 || phone.length > 15) {
        rawPhone = prompt(`Enter ${client}'s phone number, including country code:`, rawPhone);
        if (rawPhone === null) return;
        rawPhone = rawPhone.trim();
        phone = rawPhone.replace(/\D/g, '');
        if (phone.length < 8 || phone.length > 15) {
            return alert('Enter a valid phone number with the international country code.');
        }
    }
    window.saveReceiptCustomerContact('phone', rawPhone);
    window.open(`https://api.whatsapp.com/send?phone=${phone}&text=${encodeURIComponent(text)}`, '_blank');
};

window.getReceiptShareText = function() {
    if (!window.cartManager || cartManager.cart.length === 0) return '';
    const totals = cartManager.calculateTotals();
    const client = document.getElementById('client')?.value || 'Customer';
    const store = document.getElementById('storeSelect')?.value || 'Easy Receipt';
    const items = cartManager.cart.map(item => `${item.name} (x${item.qty}) - R ${(parseFloat(item.price || 0) * item.qty).toFixed(2)}`).join('\n');
    const balance = totals.change >= 0 ? `CHANGE/DEPOSIT: R ${totals.change.toFixed(2)}` : `AMOUNT DUE: R ${Math.abs(totals.change).toFixed(2)}`;
    const receiptPayload = window.getReceiptSharePayload();
    const shareLink = window.getReceiptShareLink();
    const receiptLink = shareLink ? `\n\nView receipt: ${shareLink}` : '';
    return `${store} - Official Receipt\nReceipt Ref: ${receiptPayload.id}\nDate: ${new Date().toLocaleString()}\nClient: ${client}\n---------------------------\n${items}\n---------------------------\nTOTAL BILL: R ${totals.total.toFixed(2)}\nPAID: R ${totals.totalPaid.toFixed(2)}\n${balance}${receiptLink}`;
};

window.createReceiptShareLink = function(payload, embedded = false) {
    if (!payload || !payload.id || !Array.isArray(payload.items)) return '';
    const receiptUrl = new URL('https://www.receipts.lat/shared-receipt.html');
    if (!embedded && /^\d{8}-\d{3,}$/.test(String(payload.id))) {
        return `https://www.receipts.lat/shared-receipt.html/${encodeURIComponent(payload.id)}`;
    }
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    if (encoded.length > 120000) throw new Error('This receipt is too large to encode as a shareable link.');
    receiptUrl.hash = `r=${encoded}`;
    return receiptUrl.href;
};

window.getReceiptSharePayload = function() {
    if (!window.cartManager || cartManager.cart.length === 0) return '';
    const totals = cartManager.calculateTotals();
    const receiptData = {
        store: document.getElementById('storeSelect')?.value || 'Easy Receipt',
        customer: document.getElementById('client')?.value.trim() || '',
        items: cartManager.cart.map(item => ({
            name: String(item.name || 'Item'),
            qty: Math.max(0, Number(item.qty) || 0),
            price: Math.max(0, Number(item.price) || 0)
        })),
        subtotal: totals.sub,
        discount: totals.discountAmt,
        tax: totals.txVal,
        total: totals.total,
        paid: totals.totalPaid,
        change: totals.change
    };
    const signature = JSON.stringify(receiptData);
    let snapshot = window.activeReceiptShareSnapshot;
    if (!snapshot || (snapshot.signature !== signature && !snapshot.saved)) {
        const keepCurrentReference = snapshot && !snapshot.saved;
        snapshot = {
            signature: signature,
            saved: false,
            published: false,
            payload: Object.assign({
                v: 1,
                id: keepCurrentReference ? snapshot.payload.id : RECEIPT_REF_PENDING,
                createdAt: keepCurrentReference ? snapshot.payload.createdAt : new Date().toISOString()
            }, receiptData)
        };
        window.activeReceiptShareSnapshot = snapshot;
    }
    return snapshot.payload;
};

window.getReceiptShortLink = function() {
    // A finished receipt always has its reference, so the short link exists even while publishing is being retried.
    if (!window.activeReceiptShareSnapshot?.saved) return '';
    const payload = window.getReceiptSharePayload();
    return payload && payload.id !== RECEIPT_REF_PENDING ? window.createReceiptShareLink(payload) : '';
};

// Shared links must open for the customer, so an unpublished receipt falls back to a self-contained link.
window.getReceiptShareLink = function() {
    const snapshot = window.activeReceiptShareSnapshot;
    if (!snapshot?.saved) return '';
    const payload = window.getReceiptSharePayload();
    if (!payload || payload.id === RECEIPT_REF_PENDING) return '';
    return window.createReceiptShareLink(payload, !snapshot.published);
};

window.ensureReceiptPublished = async function() {
    const snapshot = window.activeReceiptShareSnapshot;
    if (!snapshot?.saved || snapshot.published) return;
    try {
        if (typeof window.easyReceiptPublishReceipt !== 'function') throw new Error('The receipt sharing service is unavailable.');
        await window.easyReceiptPublishReceipt(snapshot.payload, true);
        snapshot.published = true;
        window.cartManager?.updateUI();
    } catch (error) {
        console.warn('Could not publish the receipt link yet.', error);
        window.msg?.('Online short link is not ready (sign in with Cloud storage). Sharing a self-contained link instead.', 'error');
    }
};

window.copyReceiptLink = async function() {
    const receiptLink = window.getReceiptShareLink();
    if (!receiptLink) return alert('The receipt link is not ready yet. Please try again in a moment.');
    try {
        await navigator.clipboard.writeText(receiptLink);
        alert('Receipt link copied to the clipboard.');
    } catch (error) {
        window.prompt('Copy this receipt link:', receiptLink);
    }
};

window.downloadReceiptText = function() {
    const text = getReceiptShareText();
    if (!text) return alert('Cart is empty! Add items before downloading.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    link.download = `receipt-${Date.now()}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
};

window.createReceiptHtmlDocument = function(payload, receiptLink = '') {
    if (!payload || !Array.isArray(payload.items)) return '';
    const link = receiptLink || window.getReceiptHtmlShareLink(payload);
    const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
    const money = value => (Number(value) || 0).toFixed(2);
    const items = payload.items.map(item => {
        item = item || {};
        const quantity = Math.max(0, Number(item.qty) || 0);
        const price = Math.max(0, Number(item.price) || 0);
        return `<tr><td>${escape(item.name || 'Item')}</td><td>${quantity}</td><td>R ${money(price)}</td><td>R ${money(price * quantity)}</td></tr>`;
    }).join('');
    const total = Number(payload.total) || 0;
    const subtotal = Number(payload.subtotal) || 0;
    const discount = Number(payload.discount) || 0;
    const tax = Number(payload.tax) || 0;
    const paid = Number(payload.paid) || 0;
    const balance = Number.isFinite(Number(payload.change)) ? Number(payload.change) : paid - total;
    const balanceLabel = balance >= 0 ? 'Change / deposit' : 'Amount due';
    const createdAt = payload.createdAt && !Number.isNaN(Date.parse(payload.createdAt))
        ? new Date(payload.createdAt).toLocaleString() : 'Not recorded';
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Receipt ${escape(payload.id || '')}</title>
<style>
    *{box-sizing:border-box}body{margin:0;padding:24px;background:#f1f5f9;color:#172033;font:14px/1.5 Arial,sans-serif}
    main{max-width:760px;margin:auto;padding:28px;background:#fff;border:1px solid #e2e8f0;border-radius:12px}
    h1{margin:0 0 4px;font-size:24px}header p{margin:0 0 18px;color:#64748b}
    .customer{padding:12px;margin:0 0 16px;border-radius:8px;background:#f8fafc}
    table{width:100%;border-collapse:collapse}th,td{padding:10px;text-align:left;border-bottom:1px solid #e2e8f0}
    th{background:#f8fafc;color:#334155}td:nth-child(n+2),th:nth-child(n+2){text-align:right;white-space:nowrap}
    .totals{max-width:360px;margin:18px 0 0 auto}.totals p{display:flex;justify-content:space-between;gap:12px;margin:7px 0}
    .link{margin-top:22px;overflow-wrap:anywhere;color:#0f766e}
    @media(max-width:600px){body{padding:0}main{padding:18px 12px;border:0;border-radius:0}h1{font-size:20px}th,td{padding:8px 5px;font-size:12px}}
    @media print{body{padding:0;background:#fff}main{max-width:none;padding:0;border:0}}
</style>
</head>
<body>
<main>
    <header><h1>${escape(payload.store || 'Receipt')}</h1><p>Receipt ${escape(payload.id || '')} · ${escape(createdAt)}</p></header>
    <p class="customer"><strong>Customer:</strong> ${escape(payload.customer || 'Guest')}</p>
    <table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>${items || '<tr><td colspan="4">No item details available.</td></tr>'}</tbody></table>
    <section class="totals">
        ${subtotal ? `<p><span>Subtotal</span><strong>R ${money(subtotal)}</strong></p>` : ''}
        ${discount ? `<p><span>Discount</span><strong>− R ${money(discount)}</strong></p>` : ''}
        ${tax ? `<p><span>Tax</span><strong>R ${money(tax)}</strong></p>` : ''}
        <p><span>Total bill</span><strong>R ${money(total)}</strong></p>
        <p><span>Amount paid</span><strong>R ${money(paid)}</strong></p>
        <p><span>${balanceLabel}</span><strong>R ${money(Math.abs(balance))}</strong></p>
    </section>
    ${link ? `<p class="link">Online receipt: <a href="${escape(link)}">${escape(link)}</a></p>` : ''}
</main>
</body>
</html>`;
};

window.getReceiptHtmlShareLink = function(payload) {
    try {
        return window.getReceiptShareLink?.() || window.createReceiptShareLink(payload, true);
    } catch (error) {
        console.warn('Online receipt link unavailable; continuing with the HTML file.', error);
        return '';
    }
};

window.downloadReceiptHtml = function(payload = window.getReceiptSharePayload()) {
    if (!payload || !Array.isArray(payload.items)) {
        alert('No receipt is available to download.');
        return false;
    }
    try {
        const receiptLink = window.getReceiptHtmlShareLink(payload);
        const html = window.createReceiptHtmlDocument(payload, receiptLink);
        const blobUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
        const fileId = String(payload.id || Date.now()).replace(/[^a-z0-9_-]+/gi, '-');
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = `receipt-${fileId}.html`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
        return true;
    } catch (error) {
        console.error('Receipt HTML download failed:', error);
        alert('Could not download the HTML receipt. Please try again.');
        return false;
    }
};

window.shareReceiptHtml = async function(payload = window.getReceiptSharePayload()) {
    if (!payload || !Array.isArray(payload.items)) return alert('No receipt is available to share.');
    let downloaded = false;
    try {
        const receiptLink = window.getReceiptHtmlShareLink(payload);
        const fileId = String(payload.id || Date.now()).replace(/[^a-z0-9_-]+/gi, '-');
        const file = typeof File === 'function'
            ? new File([window.createReceiptHtmlDocument(payload, receiptLink)], `receipt-${fileId}.html`, { type: 'text/html' })
            : null;
        const shareData = {
            title: `Receipt ${payload.id || ''}`,
            text: `Receipt from ${payload.store || 'Easy Receipt'}${receiptLink ? ` · ${receiptLink}` : ''}`,
            ...(receiptLink ? { url: receiptLink } : {}),
            ...(file ? { files: [file] } : {})
        };
        if (typeof navigator.share === 'function') {
            const canShareFile = file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
            if (canShareFile) {
                await navigator.share(shareData);
                return;
            }
            if (receiptLink) {
                await navigator.share({ title: shareData.title, text: shareData.text, url: receiptLink });
                downloaded = !!file && window.downloadReceiptHtml(payload);
                alert(downloaded
                    ? 'The receipt link was shared and the HTML file was downloaded for attaching.'
                    : 'The receipt link was shared. Use Download HTML to share the file itself.');
                return;
            }
        }
        downloaded = window.downloadReceiptHtml(payload);
        if (!downloaded) return;
        if (receiptLink && navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(receiptLink);
                alert('HTML receipt downloaded and the online link copied. Attach the HTML file to share it.');
            } catch (error) {
                console.error('Could not copy the online receipt link.', error);
                window.prompt('Copy the online receipt link:', receiptLink);
            }
            return;
        }
        alert('HTML receipt downloaded. Attach the file to share it.');
    } catch (error) {
        if (error.name === 'AbortError') return;
        console.error('Receipt HTML sharing failed:', error);
        if (!downloaded && window.downloadReceiptHtml(payload)) alert('Could not open sharing. The HTML receipt was downloaded instead.');
    }
};

window.shareReceiptPng = async function() {
    const receipt = document.getElementById('receipt-box');
    if (!receipt) return alert('No receipt is available to share.');
    if (!window.html2canvas) return alert('PNG sharing is unavailable because the image service did not load.');
    try {
        const canvas = await html2canvas(receipt, { scale: 3, backgroundColor: '#ffffff' });
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Could not create receipt image.');
        const file = new File([blob], `receipt-${Date.now()}.png`, { type: 'image/png' });
        const receiptLink = window.getReceiptShareLink();
        if (navigator.share) {
            const shareData = { title: 'Receipt', text: `View your receipt: ${receiptLink}`, url: receiptLink, files: [file] };
            if (!navigator.canShare || navigator.canShare({ files: [file] })) await navigator.share(shareData);
            else await navigator.share({ title: shareData.title, text: shareData.text, url: shareData.url });
            return;
        }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = file.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(link.href);
    } catch (error) {
        if (error.name !== 'AbortError') {
            console.error('Receipt PNG sharing failed:', error);
            alert('Could not share the PNG receipt. Please try again.');
        }
    }
};

window.shareReceiptPdf = async function() {
    const receipt = document.getElementById('receipt-box');
    if (!receipt) return alert('No receipt is available to share.');
    if (!window.html2canvas || !window.jspdf?.jsPDF) {
        return alert('PDF sharing is unavailable because the required services did not load.');
    }
    try {
        const canvas = await html2canvas(receipt, { scale: 3, backgroundColor: '#ffffff' });
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({
            orientation: canvas.width > canvas.height ? 'landscape' : 'portrait',
            unit: 'px',
            format: [canvas.width, canvas.height]
        });
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, canvas.width, canvas.height);
        const blob = pdf.output('blob');
        const file = new File([blob], `receipt-${Date.now()}.pdf`, { type: 'application/pdf' });
        const receiptLink = window.getReceiptShareLink();
        if (navigator.share) {
            const shareData = { title: 'Receipt', text: `View your receipt: ${receiptLink}`, url: receiptLink, files: [file] };
            if (!navigator.canShare || navigator.canShare({ files: [file] })) await navigator.share(shareData);
            else await navigator.share({ title: shareData.title, text: shareData.text, url: shareData.url });
            return;
        }
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = file.name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(link.href);
    } catch (error) {
        if (error.name !== 'AbortError') {
            console.error('Receipt PDF sharing failed:', error);
            alert('Could not share the PDF receipt. Please try again.');
        }
    }
};

window.shareReceiptTelegram = async function() {
    const text = getReceiptShareText();
    if (!text) return alert('Cart is empty! Add items before sharing.');

    const receiptLink = window.getReceiptShareLink();
    const shareText = receiptLink ? `${text}\n\nReceipt link: ${receiptLink}` : text;

    if (navigator.share) {
        try {
            const canvas = window.html2canvas
                ? await html2canvas(document.getElementById('receipt-box'), { scale: 2, backgroundColor: '#ffffff' })
                : null;
            const blob = canvas
                ? await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
                : null;
            const file = blob ? new File([blob], `receipt-${Date.now()}.png`, { type: 'image/png' }) : null;
            const shareData = { title: 'Receipt', text: shareText, ...(file ? { files: [file] } : {}) };

            if (!file || !navigator.canShare || navigator.canShare(shareData)) {
                await navigator.share(shareData);
                return;
            }
            await navigator.share({ title: 'Receipt', text: shareText });
            return;
        } catch (error) {
            if (error.name === 'AbortError') return;
            console.error('Native receipt sharing failed:', error);
        }
    }

    try {
        await navigator.clipboard.writeText(shareText);
        alert('Receipt copied. Choose Telegram or another app to paste it.');
    } catch (error) {
        window.prompt('Copy the receipt:', shareText);
    }
};

window.shareReceiptNative = async function() {
    const text = getReceiptShareText();
    if (navigator.share) {
        try { await navigator.share({ title: 'Receipt', text }); } catch (error) { if (error.name !== 'AbortError') console.error(error); }
    } else {
        await navigator.clipboard.writeText(text);
        alert('Receipt text copied. You can paste it into IMO or another app.');
    }
};

window.shareReceiptText = window.shareReceiptNative;

window.copyReceiptText = async function() {
    await navigator.clipboard.writeText(getReceiptShareText());
    alert('Receipt text copied to the clipboard.');
};

window.closeShareOptions = function() {
    const modal = document.getElementById('shareOptionsModal');
    if (modal) modal.remove();
};

window.getCurrentOrderText = function() {
    const itemsByName = new Map();
    (window.cartManager?.cart || []).forEach(item => {
        const name = String(item.name || '').trim();
        if (!name || name === 'Sample Product') return;
        const key = name.toLocaleLowerCase();
        const qty = Math.max(1, parseInt(item.qty, 10) || 1);
        const existing = itemsByName.get(key);
        if (existing) existing.qty += qty;
        else itemsByName.set(key, { name, qty });
    });
    return formatOrderItemsForText(Array.from(itemsByName.values()));
};

window.copyCurrentOrder = async function() {
    const text = window.getCurrentOrderText();
    if (!text) return alert('The order is empty.');
    try {
        await navigator.clipboard.writeText(text);
        alert('Order copied.');
    } catch (error) {
        window.prompt('Copy the order:', text);
    }
};

window.shareCurrentOrder = async function() {
    const text = window.getCurrentOrderText();
    if (!text) return alert('The order is empty.');
    if (navigator.share) {
        try {
            await navigator.share({ title: 'Order', text });
            return;
        } catch (error) {
            if (error.name === 'AbortError') return;
        }
    }
    try {
        await navigator.clipboard.writeText(text);
        alert('Order copied. Paste it into your preferred app.');
    } catch (error) {
        window.prompt('Copy the order:', text);
    }
};

window.openShareOptions = function() {
    if (!window.cartManager || window.cartManager.cart.length === 0) return alert('Cart is empty! Add items before sharing.');
    const existing = document.getElementById('shareOptionsModal');
    if (existing) existing.remove();
    const modal = document.createElement('div');
    modal.id = 'shareOptionsModal';
    modal.className = 'modal';
    modal.innerHTML = `<div class="modal-content" onclick="event.stopPropagation()">
        <span class="close-modal" onclick="document.getElementById('shareOptionsModal').remove()">&times;</span>
        <h3 class="modal-heading"><i class="fas fa-share-alt"></i> Share Receipt</h3>
        <div class="flex-gap-10">
            <button class="btn-secondary" onclick="copyReceiptLink(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-link"></i> Copy Receipt Link</button>
            <button class="btn-primary" onclick="shareReceiptNative(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-share-alt"></i> Share Receipt</button>
            <button class="btn-primary" onclick="openReceiptEmail(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-envelope"></i> Email</button>
            <button class="btn-primary" onclick="shareReceiptTelegram(); document.getElementById('shareOptionsModal').remove()"><i class="fab fa-telegram"></i> Share via Telegram</button>
            <button class="btn-primary" onclick="shareReceiptText(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-file-lines"></i> Share Text</button>
            <button class="btn-secondary" onclick="copyReceiptText(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-copy"></i> Copy Text</button>
            <button class="btn-primary" onclick="shareReceiptPng(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-image"></i> Share Original PNG</button>
            <button class="btn-primary" onclick="shareReceiptPdf(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-file-pdf"></i> Share as PDF</button>
            <button class="btn-primary" onclick="shareReceiptHtml(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-code"></i> Share as HTML</button>
            <button class="btn-secondary" onclick="downloadReceiptHtml(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-download"></i> Download HTML</button>
            <button class="btn-secondary" onclick="downloadReceiptText(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-file-lines"></i> Download TXT</button>
            <button class="btn-primary" onclick="window.downloadReceipt(); document.getElementById('shareOptionsModal').remove()"><i class="fas fa-download"></i> Download</button>
        </div>
    </div>`;
    document.body.appendChild(modal);
    modal.style.display = 'flex';
    modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
};

window.openReceiptEmail = function() {
    const modal = document.getElementById('receiptEmailModal');
    const email = document.getElementById('customerEmail')?.value.trim() || '';
    document.getElementById('receiptEmailTo').value = email;
    modal.classList.remove('hidden');
    modal.style.display = 'flex';
};

window.closeReceiptEmail = function() {
    const modal = document.getElementById('receiptEmailModal');
    if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
};

window.sendReceiptByEmail = async function() {
    const emailInput = document.getElementById('receiptEmailTo');
    const button = document.getElementById('sendReceiptEmailButton');
    const status = document.getElementById('receiptEmailStatus');
    if (!emailInput.checkValidity()) return emailInput.reportValidity();
    if (!window.cartManager || !window.cartManager.cart.length) return alert('Cart is empty! Add items before sending.');
    window.saveReceiptCustomerContact('email', emailInput.value.trim());
    button.disabled = true;
    button.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sending...';
    status.textContent = '';
    try {
        const canvas = await html2canvas(document.getElementById('receipt-box'), { scale: 2, backgroundColor: '#ffffff' });
        const payload = {
            action: 'sendReceiptEmail',
            toEmail: emailInput.value.trim(),
            email: emailInput.value.trim(),
            subject: document.getElementById('receiptEmailSubject').value.trim() || 'Your receipt from Easy Receipt',
            message: `Receipt from ${document.getElementById('storeSelect').value || 'Easy Receipt'}. Please see the attached receipt and view it online: ${window.getReceiptShareLink()}`,
            storeName: document.getElementById('storeSelect').value || 'Easy Receipt',
            fileData: canvas.toDataURL('image/png').split(',')[1],
            fileName: 'receipt.png',
            fileType: 'image/png'
        };
        const response = await fetch(CUSTOMER_RECEIPT_APPS_SCRIPT_URL, {
            method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload)
        });
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.message || 'Receipt could not be sent.');
        status.innerHTML = '<span class="status-success">Receipt sent successfully.</span>';
    } catch (error) {
        status.innerHTML = `<span class="status-error">Could not send receipt: ${error.message}</span>`;
    } finally {
        button.disabled = false;
        button.innerHTML = '<i class="fas fa-paper-plane"></i> Send Receipt';
    }
};

// ─── FINISH RECEIPT: confirm before share / download / copy / print ──────────
window.isReceiptFinished = function() {
    return !!window.activeReceiptShareSnapshot?.saved;
};

window.confirmChoice = function(title, text, yesLabel = 'Yes', noLabel = 'No') {
    return new Promise(resolve => {
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;z-index:1000001;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;';
        const box = document.createElement('div');
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.style.cssText = 'background:#fff;color:#1e293b;border-radius:12px;padding:22px;max-width:340px;width:100%;text-align:center;font-family:sans-serif;box-shadow:0 20px 40px rgba(0,0,0,.25);';
        const heading = document.createElement('h3');
        heading.style.margin = '0 0 8px';
        heading.textContent = title;
        const body = document.createElement('p');
        body.style.cssText = 'margin:0 0 18px;font-size:14px;';
        body.textContent = text;
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:10px;justify-content:center;';
        const done = answer => { overlay.remove(); resolve(answer); };
        [[yesLabel, true, '#16a34a', '#fff'], [noLabel, false, '#e2e8f0', '#1e293b']].forEach(([label, answer, bg, fg]) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.style.cssText = `padding:10px 22px;border:0;border-radius:8px;background:${bg};color:${fg};font-weight:700;cursor:pointer;`;
            button.addEventListener('click', () => done(answer));
            row.appendChild(button);
        });
        box.append(heading, body, row);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        row.firstChild.focus();
    });
};

window.confirmReceiptFinished = function() {
    return window.confirmChoice('Finish this receipt?', 'You are finished this receipt? It will be saved and given its receipt number.', 'Yes', 'No');
};

window.openProfileShortcut = function(target) {
    authManager.closeAuthModal();
    openView('drafts');
    if (target === 'recycle') {
        setTimeout(() => document.getElementById('draftView')?.querySelector('.draft-list-heading:last-of-type')?.scrollIntoView({ behavior: 'smooth' }), 50);
    }
};

window.finishReceipt = async function() {
    if (!window.cartManager) return false;
    if (window.isReceiptFinished()) {
        window.msg?.(`Receipt ${window.activeReceiptShareSnapshot.payload.id} is already finished.`);
        return true;
    }
    await cartManager.saveReceipt();
    return window.isReceiptFinished();
};

window.addEventListener('load', () => {
    const SHARE_ACTIONS = new Set(['shareReceiptAction', 'shareReceiptTelegram', 'shareReceiptPng', 'shareReceiptPdf', 'shareReceiptHtml',
        'shareReceiptNative', 'shareReceiptText', 'sendReceiptByEmail']);
    ['downloadReceipt', 'downloadReceiptText', 'downloadReceiptHtml', 'printReceiptOnly', 'shareReceiptAction', 'shareReceiptTelegram',
        'shareReceiptPng', 'shareReceiptPdf', 'shareReceiptNative', 'shareReceiptText', 'sendReceiptByEmail',
        'copyReceiptLink', 'copyReceiptText'].forEach(name => {
        const original = window[name];
        if (typeof original !== 'function') return;
        const isShare = SHARE_ACTIONS.has(name);
        window[name] = function(...args) {
            if (!window.cartManager || window.cartManager.cart.length === 0) return original.apply(this, args);
            const finished = window.isReceiptFinished();
            if (finished && !isShare) return original.apply(this, args);
            const ask = finished
                ? window.confirmChoice('Share receipt?', 'You are finished this receipt and you want to share?', 'Yes', 'No')
                : window.confirmReceiptFinished();
            return ask.then(async yes => {
                if (!yes) return undefined;
                if (!finished && !(await window.finishReceipt())) return undefined;
                await window.ensureReceiptPublished();
                return original.apply(this, args);
            });
        };
    });
});