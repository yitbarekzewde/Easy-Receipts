const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`customer history views in ${file}`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const start = source.indexOf('class CustomerManager');
        const end = source.indexOf('\nfunction formatItemName', start);
        assert.ok(start >= 0 && end > start);
        const customersView = { id: 'customersListView', innerHTML: '' };
        const profileView = { id: 'profileCustomerHistory', innerHTML: '' };
        const profileScreen = { hidden: true };
        const summary = { innerHTML: '' };
        const elements = { customersListView: customersView, profileCustomerHistory: profileView, profileCustomerHistoryScreen: profileScreen, customerBalanceSummary: summary };
        const saved = [{ id: 1, name: 'Customer', email: 'customer@example.com', phone: '+27123456789', picture: 'data:image/jpeg;base64,dGVzdA==', due: 100.15, deposit: 0, history: [], depositPayments: [{ amount: 3, method: 'Old method', timestamp: 'Earlier' }] }];
        const alerts = [];
        const context = vm.createContext({ document: { getElementById: id => elements[id] || null }, alert: message => alerts.push(message) });
        const manager = vm.runInContext(`${source.slice(start, end)}\nObject.create(CustomerManager.prototype)`, context);
        manager.getSavedCustomers = () => saved;
        manager.setSavedCustomers = () => {};
        manager.getDeletedCustomers = () => [];
        manager.renderCustomersList();
        assert.match(profileView.innerHTML, /profileCustomerHistory-customer-details-1/);
        assert.match(customersView.innerHTML, /customersListView-customer-details-1/);
        assert.match(profileView.innerHTML, /Download Statement \(HTML\)/);
        assert.match(profileView.innerHTML, /Earlier record/);
        assert.match(profileView.innerHTML, /Old method/);
        assert.match(profileView.innerHTML, /customer-summary-photo/);
        assert.match(profileView.innerHTML, /customer@example\.com.*\+27123456789/);

        const toggle = { setAttribute: (name, value) => { toggle[name] = value; } };
        manager.toggleProfileCustomerHistory(toggle);
        assert.equal(profileScreen.hidden, false);
        assert.equal(toggle['aria-expanded'], 'true');
        manager.toggleProfileCustomerHistory(toggle);
        assert.equal(profileScreen.hidden, true);
        assert.equal(toggle['aria-expanded'], 'false');

        const classes = new Set(['hidden']);
        elements.detail = { classList: {
            toggle: value => classes.has(value) ? classes.delete(value) : classes.add(value),
            contains: value => classes.has(value)
        } };
        const name = { getAttribute: () => 'detail', setAttribute: (key, value) => { name[key] = value; } };
        manager.toggleCustomerDetails(name);
        assert.equal(name['aria-expanded'], 'true');
        manager.toggleCustomerDetails(name);
        assert.equal(name['aria-expanded'], 'false');

        const amount = { value: '25.10' };
        const method = { value: '__custom__' };
        const custom = { value: 'Bank transfer' };
        const controls = { querySelector: selector => ({ '.customer-deposit-input': amount, '.customer-deposit-method': method, '.customer-custom-method-input': custom })[selector] };
        const button = { closest: selector => selector === '.customer-balance-controls' ? controls : profileView };
        manager.renderSelectedCustomerBalance = () => {};
        manager.updateBalance(1, button);
        assert.equal(saved[0].due, 75.05);
        assert.equal(saved[0].deposit, 0);
        assert.equal(saved[0].depositMethod, 'Bank transfer');
        assert.equal(saved[0].depositPayments.length, 2);
        assert.equal(saved[0].history[0].type, 'payment');
        assert.equal(saved[0].history[0].remainingDue, 75.05);
        assert.match(profileView.innerHTML, /Bank transfer/);
        assert.match(profileView.innerHTML, /Due after payment: R 75.05/);
        assert.equal((profileView.innerHTML.match(/Deposit payment/g) || []).length, 2);

        amount.value = '100.05';
        method.value = 'Bank transfer';
        manager.updateBalance(1, button);
        assert.equal(saved[0].due, 0);
        assert.equal(saved[0].deposit, 25);
        amount.value = '10';
        method.value = 'cash';
        manager.updateBalance(1, button);
        assert.equal(saved[0].deposit, 35);
        const historyLength = saved[0].history.length;
        amount.value = '2.001';
        manager.updateBalance(1, button);
        assert.equal(saved[0].history.length, historyLength);
        assert.match(alerts.at(-1), /two decimal places/);
        amount.value = '1';
        method.value = '__custom__';
        custom.value = ' ';
        manager.updateBalance(1, button);
        assert.equal(saved[0].history.length, historyLength);
        assert.match(alerts.at(-1), /payment method/);
    });
}

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`customer deletion can be canceled and archives after 72 hours in ${file}`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const start = source.indexOf('class CustomerManager');
        const end = source.indexOf('\nfunction formatItemName', start);
        assert.ok(start >= 0 && end > start);
        const values = new Map([['p3_saved_customers', JSON.stringify([{
            id: 7,
            name: 'Customer',
            email: 'customer@example.com',
            due: 12,
            history: [{ id: 'receipt-1', total: 15, paid: 3 }]
        }])]]);
        const storage = {
            getItem: key => values.has(key) ? values.get(key) : null,
            setItem: (key, value) => values.set(key, String(value)),
            removeItem: key => values.delete(key)
        };
        const customersView = { id: 'customersListView', innerHTML: '' };
        const profileView = { id: 'profileCustomerHistory', innerHTML: '' };
        const elements = {
            customersListView: customersView,
            profileCustomerHistory: profileView,
            customerBalanceSummary: { innerHTML: '' }
        };
        const alerts = [];
        const intervals = [];
        const clearedIntervals = [];
        const context = vm.createContext({
            localStorage: storage,
            document: {
                getElementById: id => elements[id] || null,
                querySelectorAll: () => []
            },
            window: {
                setInterval: (callback, delay) => {
                    intervals.push({ callback, delay });
                    return intervals.length;
                },
                clearInterval: id => clearedIntervals.push(id)
            },
            findSameDayDuplicateReceipt: () => null,
            confirm: () => true,
            alert: message => alerts.push(message)
        });
        const manager = vm.runInContext(`${source.slice(start, end)}\nObject.create(CustomerManager.prototype)`, context);

        manager.deleteCustomer(7);
        let active = JSON.parse(values.get('p3_saved_customers'));
        assert.equal(active.length, 1, 'scheduled customer remains active');
        assert.ok(active[0].deletionRequestedAt > 0);
        assert.match(profileView.innerHTML, /Moves to Deleted customers in/);
        assert.match(profileView.innerHTML, /customer-delete-cancel/);
        assert.doesNotMatch(profileView.innerHTML, /customer-history-delete/);

        manager.cancelCustomerDeletion(7);
        active = JSON.parse(values.get('p3_saved_customers'));
        assert.equal(active.length, 1);
        assert.equal('deletionRequestedAt' in active[0], false);
        assert.match(profileView.innerHTML, /customer-history-delete/);
        assert.deepEqual(clearedIntervals, [1]);

        manager.deleteCustomer(7);
        active[0].deletionRequestedAt = Date.now() - 72 * 60 * 60 * 1000 - 1;
        storage.setItem('p3_saved_customers', JSON.stringify(active));
        storage.setItem('p3_active_customer', '7');
        assert.equal(intervals[1].delay, 1000);
        intervals[1].callback();
        manager.cancelCustomerDeletion(7);
        manager.renderCustomersList();

        assert.deepEqual(JSON.parse(values.get('p3_saved_customers')), []);
        const archived = JSON.parse(values.get('p3_deleted_customers'));
        assert.equal(archived.length, 1);
        assert.equal(archived[0].name, 'Customer');
        assert.equal(archived[0].history[0].id, 'receipt-1');
        assert.ok(archived[0].deletedAt > 0);
        assert.equal(storage.getItem('p3_active_customer'), null);
        assert.deepEqual(clearedIntervals, [1, 2]);
        assert.match(profileView.innerHTML, /Deleted customers \(1\)/);
        assert.doesNotMatch(profileView.innerHTML, /<button|customer-history-delete|customer-delete-cancel/);
        assert.ok(alerts.some(message => /no pending deletion/.test(message)));
        assert.ok(alerts.some(message => /scheduled to move/.test(message)));
        assert.ok(alerts.some(message => /Deletion canceled/.test(message)));
    });
}

test('developer contact links resolve from both app entry points', () => {
    const root = path.join(__dirname, '..');
    const rootIndex = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const hostedIndex = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
    assert.match(rootIndex, /href="public\/developer-contact\.html"/);
    assert.match(hostedIndex, /href="developer-contact\.html"/);
    assert.ok(fs.existsSync(path.join(root, 'public', 'developer-contact.html')));
});

test('deleted customer archive is synced, owner-private, and included in data export', () => {
    const root = path.join(__dirname, '..');
    const cloudSync = fs.readFileSync(path.join(root, 'public', 'cloud-sync.js'), 'utf8');
    const businessKeys = cloudSync.match(/const BUSINESS_KEYS = new Set\(\[([\s\S]*?)\]\);/)[1];
    const catalogKeys = cloudSync.match(/const CATALOG_KEYS = new Set\(\[([\s\S]*?)\]\);/)[1];
    const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
    const businessRule = rules.match(/function isValidBusinessKey\(key\) \{\s*return key\.matches\('([^']+)'\);/)[1];
    const catalogRule = rules.match(/function isCatalogKey\(key\) \{\s*return key\.matches\('([^']+)'\);/)[1];
    const userData = fs.readFileSync(path.join(root, 'user-data.html'), 'utf8');

    assert.match(businessKeys, /p3_deleted_customers/);
    assert.doesNotMatch(catalogKeys, /p3_deleted_customers/);
    assert.match(businessRule, /p3_deleted_customers/);
    assert.doesNotMatch(catalogRule, /p3_deleted_customers/);
    assert.match(rules, /allow create, update: if isOwner\(uid\) && validBusinessData\(key\)/);
    assert.match(userData, /p3_deleted_customers/);
    assert.match(userData, /Deleted customers/);
});

for (const file of ['index.html', path.join('public', 'index.html')]) {
    test(`customer history entry point in ${file}`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        assert.match(source, /class="btn-primary account-customer-toggle"[^>]*onclick="customerManager\.toggleProfileCustomerHistory\(this\)"/);
        assert.match(source, /id="profileCustomerHistoryScreen"[^>]*hidden/);
        assert.match(source, /id="profileCustomerHistory"/);
        assert.match(source, /class="profile-customer-screen-close"/);
        assert.match(source, /onclick="shareReceiptHtml\(\); closeShareOptions\(\)"/);
        assert.match(source, /onclick="downloadReceiptHtml\(\); closeShareOptions\(\)"/);
    });

    test(`customer creation can open the contacts picker in ${file}`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        assert.match(source, /id="newCustomerPhone"/);
        assert.match(source, /customerManager\.chooseCustomerContact\(\)/);
    });
}

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`customer statement HTML contains transactions and legacy payments in ${file}`, async () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const start = source.indexOf('class CustomerManager');
        const end = source.indexOf('\nfunction formatItemName', start);
        assert.ok(start >= 0 && end > start);
        let downloadedBlob;
        let clicked = false;
        const link = { click: () => { clicked = true; }, remove: () => {} };
        const context = vm.createContext({
            Blob,
            URL: {
                createObjectURL: blob => { downloadedBlob = blob; return 'blob:statement'; },
                revokeObjectURL: () => {}
            },
            window: { setTimeout: callback => callback() },
            document: {
                createElement: () => link,
                body: { appendChild: () => {} }
            },
            alert: message => { throw new Error(message); }
        });
        const manager = vm.runInContext(`${source.slice(start, end)}\nObject.create(CustomerManager.prototype)`, context);
        manager.getSavedCustomers = () => [{
            id: 1,
            name: 'A "Customer"',
            history: [{
                timestamp: '2024-01-02',
                store: 'Shop, South',
                receiptRef: 'ER-"1',
                total: 25,
                paid: 20,
                items: [{ name: 'Apple <script>', qty: 1, price: 25 }]
            }],
            depositPayments: [{ amount: 5, method: 'Cash, old', timestamp: '2023-12-01' }]
        }];
        manager.downloadCustomerStatement(1);
        assert.equal(clicked, true);
        assert.equal(link.download, 'a-customer-transaction-statement.html');
        const html = await downloadedBlob.text();
        assert.match(html, /<html lang="en">/);
        assert.match(html, /Shop, South/);
        assert.match(html, /Cash, old/);
        assert.match(html, /ER-&quot;1/);
        assert.match(html, /Apple &lt;script&gt;/);
        assert.doesNotMatch(html, /text\/csv|\.csv/i);
    });

    test(`saved receipt dialog exposes close, share, and PDF actions in ${file}`, () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        assert.match(source, /class="text-receipt-close close-modal"/);
        assert.match(source, /class="btn-primary text-receipt-share"/);
        assert.match(source, /class="btn-primary text-receipt-download"/);
        assert.match(source, /downloadTextReceiptPdf\(receiptPayload, status\)/);
        assert.match(source, /window\.shareReceiptHtml/);
        assert.match(source, /window\.downloadReceiptHtml/);
        assert.match(source, /Share as HTML/);
        assert.match(source, /Download HTML/);
        assert.match(source, /type: 'text\/html;charset=utf-8'/);
        assert.match(source, /case 'tempTextReceiptModal': window\.closeTextReceipt\?\.\(\)/);
    });

    test(`receipt HTML can be downloaded and shared as a file in ${file}`, async () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const start = source.indexOf('window.createReceiptHtmlDocument = function');
        const end = source.indexOf('window.shareReceiptPng = async function', start);
        assert.ok(start >= 0 && end > start);
        const payload = {
            id: '20261202-001',
            store: '<Shop>',
            customer: 'Customer',
            createdAt: '2026-12-02T10:00:00Z',
            items: [{ name: 'Apple <script>', qty: 2, price: 3 }],
            subtotal: 6,
            discount: 0.5,
            tax: 0.3,
            total: 5.8,
            paid: 5.8,
            change: 0
        };
        let downloadedBlob;
        let downloadedName;
        let shared;
        const context = vm.createContext({
            Blob,
            File: class extends Blob {
                constructor(parts, name, options) {
                    super(parts, options);
                    this.name = name;
                }
            },
            URL: {
                createObjectURL: blob => { downloadedBlob = blob; return 'blob:receipt'; },
                revokeObjectURL: () => {}
            },
            navigator: {
                canShare: () => true,
                share: async data => { shared = data; }
            },
            document: {
                createElement: () => ({
                    click: () => {},
                    remove: () => {},
                    set download(value) { downloadedName = value; }
                }),
                body: { appendChild: () => {} }
            },
            window: {
                getReceiptShareLink: () => '',
                createReceiptShareLink: () => { throw new Error('Receipt is too large for a link.'); },
                setTimeout: callback => callback()
            },
            alert: message => { throw new Error(message); },
            console: { warn: () => {}, error: console.error }
        });
        vm.runInContext(source.slice(start, end), context);
        assert.equal(context.window.downloadReceiptHtml(payload), true);
        assert.equal(downloadedName, 'receipt-20261202-001.html');
        const html = await downloadedBlob.text();
        assert.match(html, /&lt;Shop&gt;/);
        assert.match(html, /Apple &lt;script&gt;/);
        assert.match(html, /Discount/);
        assert.match(html, /Tax/);
        await context.window.shareReceiptHtml(payload);
        assert.equal(shared.files[0].name, 'receipt-20261202-001.html');
        assert.equal(shared.files[0].type, 'text/html');
    });
}

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`contacts picker fills customer name, email, and phone in ${file}`, async () => {
        const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
        const start = source.indexOf('class CustomerManager');
        const end = source.indexOf('\nfunction formatItemName', start);
        assert.ok(start >= 0 && end > start);
        const elements = {
            newCustomerName: { value: '' },
            newCustomerPhone: { value: '' },
            newCustomerEmail: { value: '' }
        };
        let selectionRequest;
        const context = vm.createContext({
            navigator: {
                contacts: {
                    select: async (properties, options) => {
                        selectionRequest = { properties, options };
                        return [{ name: ['Contact Name'], tel: ['+27123456789'], email: ['customer@example.com'] }];
                    }
                }
            },
            document: { getElementById: id => elements[id] || null },
            alert: message => { throw new Error(message); },
            console
        });
        const manager = vm.runInContext(`${source.slice(start, end)}\nObject.create(CustomerManager.prototype)`, context);
        await manager.chooseCustomerContact();
        assert.equal(selectionRequest.properties.join(','), 'name,tel,email');
        assert.equal(selectionRequest.options.multiple, false);
        assert.equal(elements.newCustomerName.value, 'Contact Name');
        assert.equal(elements.newCustomerPhone.value, '+27123456789');
        assert.equal(elements.newCustomerEmail.value, 'customer@example.com');
    });
}
