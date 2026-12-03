const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

for (const file of ['main.js', path.join('public', 'main.js')]) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const classStart = source.indexOf('class CustomerManager');
    const classEnd = source.indexOf('\nfunction formatItemName', classStart);

    test(`customer entry form includes email and photo fields in ${file}`, () => {
        const html = fs.readFileSync(path.join(__dirname, '..', file === 'main.js' ? 'index.html' : path.join('public', 'index.html')), 'utf8');
        assert.match(html, /id="newCustomerEmail"/);
        assert.match(html, /id="newCustomerPhone"/);
        assert.match(html, /id="newCustomerPicture"[^>]*accept="image\/jpeg,image\/png,image\/webp"/);
        assert.match(html, /customerManager\.handleCustomerPictureUpload\(event\)/);
        assert.match(html, /id="customerCreateForm"[^>]*hidden/);
        assert.match(html, /id="showCustomerFormButton"[\s\S]*?Add Customers/);
        assert.match(html, /id="addCustomerButton"[\s\S]*?Save Customer/);
        const phoneField = html.match(/<div class="customer-phone-entry">([\s\S]*?)<\/div>/);
        assert.ok(phoneField);
        assert.match(phoneField[1], /id="newCustomerPhone"/);
        assert.match(phoneField[1], /customerManager\.chooseCustomerContact\(\)/);
    });

    test(`Add Customers control opens and closes the form accessibly in ${file}`, () => {
        const form = { hidden: true };
        const trigger = {
            hidden: false,
            setAttribute(name, value) { this[name] = value; }
        };
        let focused = false;
        const elements = {
            customerCreateForm: form,
            showCustomerFormButton: trigger,
            newCustomerName: { focus() { focused = true; } }
        };
        const context = vm.createContext({ document: { getElementById: id => elements[id] || null } });
        const manager = vm.runInContext(`${source.slice(classStart, classEnd)}\nObject.create(CustomerManager.prototype)`, context);

        manager.toggleCustomerEntryForm(true);
        assert.equal(form.hidden, false);
        assert.equal(trigger.hidden, true);
        assert.equal(trigger['aria-expanded'], 'true');
        assert.equal(focused, true);
        manager.toggleCustomerEntryForm(false);
        assert.equal(form.hidden, true);
        assert.equal(trigger.hidden, false);
        assert.equal(trigger['aria-expanded'], 'false');
    });

    test(`customer picture is resized before preview and save in ${file}`, () => {
        const elements = {
            newCustomerPicturePreview: {
                hidden: true,
                removeAttribute(name) { delete this[name]; }
            },
            addCustomerButton: { disabled: false }
        };
        let canvasSize;
        const context2d = { fillRect() {}, drawImage() {} };
        const canvas = {
            width: 0,
            height: 0,
            getContext: () => context2d,
            toDataURL: (type, quality) => {
                canvasSize = [canvas.width, canvas.height];
                assert.equal(type, 'image/jpeg');
                assert.equal(quality, 0.8);
                return 'data:image/jpeg;base64,compressed';
            }
        };
        class FileReaderMock {
            readAsDataURL() {
                this.result = 'data:image/png;base64,source';
                this.onload();
            }
        }
        class ImageMock {
            set src(value) {
                this.source = value;
                this.naturalWidth = 640;
                this.naturalHeight = 480;
                this.onload();
            }
        }
        const context = vm.createContext({
            FileReader: FileReaderMock,
            Image: ImageMock,
            document: {
                getElementById: id => elements[id] || null,
                createElement: tag => {
                    assert.equal(tag, 'canvas');
                    return canvas;
                }
            },
            alert: message => { throw new Error(message); },
            console
        });
        const manager = vm.runInContext(`${source.slice(classStart, classEnd)}\nObject.create(CustomerManager.prototype)`, context);
        const event = { target: { files: [{ type: 'image/png', size: 1024 }], value: 'selected.png', disabled: false } };
        manager.handleCustomerPictureUpload(event);
        assert.deepEqual(canvasSize, [320, 240]);
        assert.equal(manager.pendingCustomerPicture, 'data:image/jpeg;base64,compressed');
        assert.equal(elements.newCustomerPicturePreview.src, manager.pendingCustomerPicture);
        assert.equal(elements.newCustomerPicturePreview.hidden, false);
        assert.equal(elements.addCustomerButton.disabled, false);
        assert.equal(event.target.disabled, false);
        assert.equal(manager.customerPictureProcessing, false);
    });

    test(`manual customer creation saves email, phone, and picture in ${file}`, () => {
        const storage = {};
        const elements = {
            newCustomerName: { value: 'Customer One' },
            newCustomerProfileName: { value: '' },
            newCustomerEmail: { value: 'customer@example.com', checkValidity: () => true },
            newCustomerPhone: { value: '+27123456789' },
            newCustomerPicture: { value: 'customer.png' },
            newCustomerPicturePreview: { hidden: false, removeAttribute(name) { delete this[name]; } },
            customerCreateForm: { hidden: false },
            showCustomerFormButton: { hidden: true, setAttribute(name, value) { this[name] = value; } }
        };
        const context = vm.createContext({
            document: { getElementById: id => elements[id] || null },
            localStorage: {
                getItem: key => storage[key] || null,
                setItem: (key, value) => { storage[key] = value; }
            },
            alert: message => { throw new Error(message); },
            console
        });
        const manager = vm.runInContext(`${source.slice(classStart, classEnd)}\nObject.create(CustomerManager.prototype)`, context);
        manager.renderCustomersList = () => {};
        manager.renderCustomerSuggestions = () => {};
        manager.pendingCustomerPicture = 'data:image/jpeg;base64,compressed';
        manager.addCustomerManual();

        const [customer] = JSON.parse(storage.p3_saved_customers);
        assert.equal(customer.name, 'Customer One');
        assert.equal(customer.email, 'customer@example.com');
        assert.equal(customer.phone, '+27123456789');
        assert.equal(customer.picture, 'data:image/jpeg;base64,compressed');
        assert.equal(elements.newCustomerName.value, '');
        assert.equal(elements.newCustomerEmail.value, '');
        assert.equal(elements.newCustomerPhone.value, '');
        assert.equal(elements.newCustomerPicture.value, '');
        assert.equal(elements.customerCreateForm.hidden, true);
        assert.equal(elements.showCustomerFormButton.hidden, false);
        assert.equal(manager.pendingCustomerPicture, null);
    });

    test(`legacy profile name field still creates a customer in ${file}`, () => {
        const storage = {};
        const elements = {
            newCustomerName: { value: '' },
            newCustomerProfileName: { value: 'Legacy Profile' },
            newCustomerEmail: { value: '', checkValidity: () => true },
            newCustomerPhone: { value: '' },
            newCustomerPicture: { value: '' }
        };
        const context = vm.createContext({
            document: { getElementById: id => elements[id] || null },
            localStorage: {
                getItem: key => storage[key] || null,
                setItem: (key, value) => { storage[key] = value; }
            },
            alert: message => { throw new Error(message); },
            console
        });
        const manager = vm.runInContext(`${source.slice(classStart, classEnd)}\nObject.create(CustomerManager.prototype)`, context);
        manager.renderCustomersList = () => {};
        manager.renderCustomerSuggestions = () => {};
        manager.addCustomerManual();
        assert.equal(JSON.parse(storage.p3_saved_customers)[0].name, 'Legacy Profile');
    });
}
