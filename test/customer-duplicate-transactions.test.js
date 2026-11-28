const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function createCustomerManager(file, customer, snapshots) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const helperStart = source.indexOf('function findSameDayDuplicateReceipt(');
    const helperEnd = source.indexOf('\nfunction buildDuplicateReceiptConfirmationMessage', helperStart);
    const classStart = source.indexOf('class CustomerManager');
    const classEnd = source.indexOf('\nfunction formatItemName', classStart);
    assert.ok(helperStart >= 0 && helperEnd > helperStart);
    assert.ok(classStart >= 0 && classEnd > classStart);

    const values = new Map([
        ['p3_saved_customers', JSON.stringify([customer])],
        ['p3_pos_snapshots', JSON.stringify(snapshots)]
    ]);
    const alerts = [];
    const confirmations = [];
    const context = vm.createContext({
        localStorage: {
            getItem: key => values.get(key) || null,
            setItem: (key, value) => values.set(key, value)
        },
        confirm: message => { confirmations.push(message); return true; },
        alert: message => alerts.push(message),
        renderSavedReceipts() {},
        renderDownloadedReceipts() {}
    });
    const manager = vm.runInContext(
        `${source.slice(helperStart, helperEnd)}\n${source.slice(classStart, classEnd)}\nObject.create(CustomerManager.prototype)`,
        context
    );
    manager.renderCustomersList = () => {};
    manager.renderCustomerSuggestions = () => {};
    manager.renderSelectedCustomerBalance = () => {};
    return { manager, values, alerts, confirmations };
}

for (const file of ['main.js', path.join('public', 'main.js')]) {
    test(`duplicate customer transactions are identified and removed safely in ${file}`, () => {
        const first = {
            id: 'sale-1',
            receiptRef: 'ref-1',
            timestamp: new Date(2026, 10, 28, 8).toISOString(),
            total: 25,
            paid: 5,
            items: [{ name: 'Tea', qty: 2, price: 12.5 }]
        };
        const duplicate = {
            ...first,
            id: 'sale-2',
            receiptRef: 'ref-2',
            timestamp: new Date(2026, 10, 28, 9).toISOString()
        };
        const payment = { id: 'payment-1', type: 'payment', amount: 7, paid: 7, total: 7, items: [] };
        const nextDaySale = {
            ...first,
            id: 'sale-3',
            receiptRef: 'ref-3',
            timestamp: new Date(2026, 10, 29, 9).toISOString()
        };
        const customer = {
            id: 42,
            name: 'Customer',
            due: 33,
            deposit: 0,
            history: [first, payment, duplicate, nextDaySale]
        };
        const snapshots = [
            { id: first.id, receiptRef: first.receiptRef, client: customer.name },
            { id: duplicate.id, receiptRef: duplicate.receiptRef, client: customer.name },
            { id: nextDaySale.id, receiptRef: nextDaySale.receiptRef, client: customer.name }
        ];
        const { manager, values, confirmations, alerts } = createCustomerManager(file, customer, snapshots);

        assert.deepEqual(Array.from(manager.getDuplicateTransactionHistoryIndices(customer)), [2]);
        const moreMenu = { hidden: false };
        manager.removeDuplicateTransactions(42, { closest: () => moreMenu });

        const savedCustomer = JSON.parse(values.get('p3_saved_customers'))[0];
        const savedSnapshots = JSON.parse(values.get('p3_pos_snapshots'));
        assert.deepEqual(savedCustomer.history.map(entry => entry.id), ['sale-1', 'payment-1', 'sale-3']);
        assert.equal(savedCustomer.due, 13);
        assert.equal(savedCustomer.deposit, 0);
        assert.deepEqual(savedSnapshots.map(snapshot => snapshot.receiptRef), ['ref-1', 'ref-3']);
        assert.match(confirmations[0], /Original transactions will be kept/);
        assert.match(alerts[0], /original transaction was kept/i);
        assert.equal(moreMenu.hidden, true);
    });

    test(`removing a duplicate deposit transaction reduces customer credit in ${file}`, () => {
        const first = {
            id: 'sale-1',
            receiptRef: 'ref-1',
            timestamp: new Date(2026, 10, 28, 8).toISOString(),
            total: 10,
            paid: 15,
            items: [{ name: 'Soap', qty: 1, price: 10 }]
        };
        const duplicate = {
            ...first,
            id: 'sale-2',
            receiptRef: 'ref-2',
            timestamp: new Date(2026, 10, 28, 9).toISOString()
        };
        const customer = { id: 42, name: 'Customer', due: 0, deposit: 10, history: [first, duplicate] };
        const { manager, values } = createCustomerManager(file, customer, []);

        manager.removeDuplicateTransaction(42, 1);

        const savedCustomer = JSON.parse(values.get('p3_saved_customers'))[0];
        assert.deepEqual(savedCustomer.history.map(entry => entry.id), ['sale-1']);
        assert.equal(savedCustomer.due, 0);
        assert.equal(savedCustomer.deposit, 5);
    });
}
