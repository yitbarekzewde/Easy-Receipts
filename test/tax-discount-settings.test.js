const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`tax and discount settings are applied in ${file}`, () => {
        const source = read(file);
        const authStart = source.indexOf('class AuthManager');
        const authEnd = source.indexOf('\nclass StoreManager', authStart);
        const totalsStart = source.indexOf('    calculateTotals() {', source.indexOf('class CartManager'));
        const totalsEnd = source.indexOf('\n    editAdjustment(type)', totalsStart);
        const editStart = totalsEnd + 1;
        const editEnd = source.indexOf('\n    updateUI()', editStart);
        assert.ok(authStart >= 0 && authEnd > authStart);
        assert.ok(totalsStart >= 0 && totalsEnd > totalsStart);
        assert.ok(editEnd > editStart);

        const storedValues = new Map([['p3_app_settings', JSON.stringify({ defaultTax: '8.5' })]]);
        const visibility = { taxHidden: false, discountHidden: false, receiptTaxHidden: false, receiptDiscountHidden: false };
        const fields = {
            discount: { value: '10' },
            tax: { value: '10' },
            paid: { value: '0' },
            online: { value: '0' },
            settingEnableTax: { checked: false },
            settingEnableDiscount: { checked: true },
            defaultTaxSetting: { classList: { toggle: (name, hidden) => { visibility.taxHidden = hidden; } } },
            defaultDiscountSetting: { classList: { toggle: (name, hidden) => { visibility.discountHidden = hidden; } } },
            taxControl: { classList: { toggle: (name, hidden) => { visibility.receiptTaxHidden = hidden; } } },
            discountControl: { classList: { toggle: (name, hidden) => { visibility.receiptDiscountHidden = hidden; } } },
            taxEditValue: { textContent: '' },
            discountEditValue: { textContent: '' }
        };
        const prompts = [];
        const alerts = [];
        const context = vm.createContext({
            localStorage: { getItem: key => storedValues.get(key) || null },
            prompt: message => { prompts.push(message); return '12.5'; },
            alert: message => alerts.push(message),
            document: {
                getElementById: id => fields[id]
            }
        });
        const authManager = vm.runInContext(
            `${source.slice(authStart, authEnd)}\nObject.create(AuthManager.prototype)`,
            context
        );
        assert.equal(authManager.getStoredSettings().enableTax, true);
        assert.equal(authManager.getStoredSettings().enableDiscount, true);
        assert.equal(authManager.getStoredSettings().defaultDiscount, '0.00');
        authManager.settings = authManager.getStoredSettings();
        authManager.updateDefaultAdjustmentSettingVisibility();
        assert.equal(visibility.taxHidden, true);
        assert.equal(visibility.discountHidden, false);
        fields.settingEnableTax.checked = true;
        fields.settingEnableDiscount.checked = false;
        authManager.updateDefaultAdjustmentSettingVisibility();
        assert.equal(visibility.taxHidden, false);
        assert.equal(visibility.discountHidden, true);
        authManager.settings.enableTax = false;
        authManager.settings.enableDiscount = false;
        authManager.updateReceiptAdjustmentControls();
        assert.equal(visibility.receiptTaxHidden, true);
        assert.equal(visibility.receiptDiscountHidden, true);
        authManager.settings.enableTax = true;
        authManager.updateReceiptAdjustmentControls();
        assert.equal(visibility.receiptTaxHidden, false);
        assert.equal(visibility.receiptDiscountHidden, true);

        context.authManager = { settings: { enableTax: true, enableDiscount: true } };
        const cart = vm.runInContext(
            `class TotalsTester { ${source.slice(totalsStart, totalsEnd)} }\nnew TotalsTester()`,
            context
        );
        cart.cart = [{ price: 50, qty: 2 }];
        assert.equal(cart.calculateTotals().total, 99);

        context.authManager.settings.enableTax = false;
        context.authManager.settings.enableDiscount = false;
        assert.equal(cart.calculateTotals().total, 100);
        assert.equal(cart.calculateTotals().discountAmt, 0);
        assert.equal(cart.calculateTotals().txVal, 0);

        context.authManager.settings.enableTax = true;
        context.authManager.settings.enableDiscount = false;
        context.authManager.updateReceiptAdjustmentControls = () => {};
        const editor = vm.runInContext(
            `class AdjustmentEditor { ${source.slice(editStart, editEnd)} }\nnew AdjustmentEditor()`,
            context
        );
        editor.updateUI = () => {};
        editor.editAdjustment('tax');
        assert.equal(fields.tax.value, '12.50');
        assert.equal(prompts.length, 1);
        editor.editAdjustment('discount');
        assert.equal(fields.discount.value, '10');
        assert.equal(prompts.length, 1);
        assert.match(alerts[0], /disabled in profile settings/);
    });
}

for (const file of ['styles.css', path.join('public', 'styles.css')]) {
    test(`disabled receipt adjustment controls stay hidden in ${file}`, () => {
        const source = read(file);
        assert.match(source, /\.receipt-adjustment-control\.hidden\s*\{\s*display:\s*none;\s*\}/);
    });
}

for (const file of ['index.html', path.join('public', 'index.html')]) {
    test(`receipt adjustments are editable buttons in ${file}`, () => {
        const source = read(file);
        assert.match(source, /id="discountEditButton"[^>]*onclick="cartManager\.editAdjustment\('discount'\)"/);
        assert.match(source, /id="taxEditButton"[^>]*onclick="cartManager\.editAdjustment\('tax'\)"/);
        assert.match(source, /<input type="hidden" id="discount"/);
        assert.match(source, /<input type="hidden" id="tax"/);
        assert.match(source, /id="settingEnableTax"/);
        assert.match(source, /id="settingEnableDiscount"/);
        assert.match(source, /id="settingDefaultDiscount"/);
        assert.match(source, /id="defaultTaxSetting"/);
        assert.match(source, /id="defaultDiscountSetting"/);
        assert.match(source, /id="settingEnableTax" onchange="authManager\.updateDefaultAdjustmentSettingVisibility\(\)"/);
        assert.match(source, /id="settingEnableDiscount" onchange="authManager\.updateDefaultAdjustmentSettingVisibility\(\)"/);
    });
}
