(() => {
    const readArray = key => {
        try {
            const value = JSON.parse(localStorage.getItem(key) || '[]');
            return Array.isArray(value) ? value : [];
        } catch (error) {
            return [];
        }
    };
    const readObject = key => {
        try {
            const value = JSON.parse(localStorage.getItem(key) || '{}');
            return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        } catch (error) {
            return {};
        }
    };
    const escapeHtml = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    const money = value => `R ${Number(value || 0).toFixed(2)}`;
    let scanAudioContext = null;
    function prepareScanSound() {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return null;
        try {
            if (!scanAudioContext) scanAudioContext = new AudioContextClass();
            if (scanAudioContext.state === 'suspended') {
                scanAudioContext.resume().catch(error => console.warn('Could not enable barcode scan sound:', error));
            }
            return scanAudioContext;
        } catch (error) {
            console.warn('Could not prepare barcode scan sound:', error);
            return null;
        }
    }
    function playScanSound() {
        const context = prepareScanSound();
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
        const recordedCount = readArray('p3_pos_snapshots').reduce((max, snapshot) => {
            const match = String(snapshot.receiptRef || '').match(new RegExp(`^${datePrefix}(\\d+)$`));
            return match ? Math.max(max, Number(match[1])) : max;
        }, 0);
        const nextCount = Math.max(savedCount, recordedCount) + 1;
        sequences[dateKey] = nextCount;
        localStorage.setItem('p3_receipt_sequences', JSON.stringify(sequences));
        return `${datePrefix}${String(nextCount).padStart(3, '0')}`;
    }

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

    function buildReceiptSharePayload(receipt) {
        return {
            v: 1,
            id: receipt.receiptRef,
            createdAt: receipt.createdAt,
            store: receipt.store,
            customer: receipt.client,
            items: receipt.items.map(item => ({
                name: String(item.name || 'Item'),
                qty: Math.max(0, Number(item.qty) || 0),
                price: Math.max(0, Number(item.price) || 0)
            })),
            subtotal: receipt.subtotal,
            discount: 0,
            tax: 0,
            total: receipt.total,
            paid: receipt.paid,
            change: receipt.paid - receipt.total
        };
    }

    function buildReceiptShareUrl(receipt) {
        if (!/^\d{8}-\d{3,}$/.test(String(receipt.receiptRef || ''))) {
            throw new Error('The receipt reference is invalid.');
        }
        return new URL(`/shared-receipts.html/${encodeURIComponent(receipt.receiptRef)}`, window.location.origin).href;
    }

    let stockItems = readArray('p3_stock_items');
    const boxMappings = readArray('p3_box_barcodes');
    const autoPrices = readObject('p3_auto_prices');
    let customers = readArray('p3_saved_customers');
    let cart = readArray('p3_active_cart').filter(item => item.name && item.name !== 'Sample Product');
    let products = [];
    let cameraStream = null;
    let detector = null;
    let cameraPendingProduct = null;
    let cameraPendingDefaultQty = 1;
    let cameraIgnoredCode = '';
    let currentReceipt = null;
    const pendingBarcodeLookups = new Set();

    const elements = Object.fromEntries([
        'posStore', 'posCustomer', 'customerBalance', 'customerForm', 'newCustomerName', 'newCustomerIdType', 'newCustomerIdNumber', 'newCustomerIdStatus', 'newCustomerPhone', 'newCustomerEmail',
        'showCustomerForm', 'saveCustomer', 'posBarcodeInput', 'addBarcode', 'toggleCamera', 'cameraPanel',
        'cameraPreview', 'scanStatus', 'productSearch', 'productCount', 'productGrid', 'cartCount', 'cartLines', 'emptyCart',
        'clearCart', 'recentPanel', 'showRecentSales', 'sheetBackdrop',
        'totalValue', 'cashPaid', 'onlinePaid', 'balanceLabel', 'balanceValue', 'completeSale', 'printReceipt', 'checkoutStatus',
        'recentSales', 'printReceiptContent', 'cameraQtyPanel', 'cameraQtyLabel', 'cameraQtyInput', 'cameraQtyConfirm', 'cameraQtySkip'
    ].map(id => [id, document.getElementById(id)]));

    function priceFor(name, fallback = 0) {
        const price = autoPrices[String(name || '').trim().toLowerCase()]?.price;
        return Number(price) > 0 ? Number(price) : Number(fallback || 0);
    }

    function buildProducts() {
        const list = stockItems.map(item => ({
            id: String(item.id ?? item.barcode ?? item.name),
            stockItemId: item.id,
            barcode: String(item.barcode || '').trim(),
            caseBarcode: String(item.caseBarcode || '').trim(),
            unitsPerBox: Math.max(1, Math.round(Number(item.unitsPerBox) || 1)),
            name: String(item.name || '').trim(),
            category: String(item.category || 'Stock'),
            price: priceFor(item.name, item.sellPrice),
            stockQty: Number.isFinite(Number(item.qty)) ? Number(item.qty) : null,
            requiresSetup: Boolean(item.importedFrom && (Number(item.sellPrice) <= 0 || Number(item.qty) <= 0))
        })).filter(item => item.name);

        boxMappings.forEach(mapping => {
            const existing = list.find(item => item.name.toLowerCase() === String(mapping.name || '').trim().toLowerCase());
            if (existing) {
                existing.caseBarcode ||= String(mapping.barcode || '').trim();
                existing.unitsPerBox = Math.max(1, Math.round(Number(mapping.unitsPerBox) || 1));
            } else if (mapping.name) {
                list.push({
                    id: `box-${String(mapping.barcode || mapping.name)}`,
                    stockItemId: null,
                    barcode: '',
                    caseBarcode: String(mapping.barcode || '').trim(),
                    unitsPerBox: Math.max(1, Math.round(Number(mapping.unitsPerBox) || 1)),
                    name: String(mapping.name).trim(),
                    category: 'Box barcode',
                    price: priceFor(mapping.name),
                    stockQty: null
                });
            }
        });

        Object.entries(autoPrices).forEach(([key, item]) => {
            const name = String(item?.originalName || '').trim();
            if (name && !list.some(product => product.name.toLowerCase() === name.toLowerCase())) {
                list.push({ id: `price-${key}`, stockItemId: null, barcode: '', caseBarcode: '', unitsPerBox: 1, name, category: 'Other', price: Number(item.price) || 0, stockQty: null });
            }
        });
        return list.sort((left, right) => left.name.localeCompare(right.name));
    }

    function persistCart() {
        if (cart.length) localStorage.setItem('p3_active_cart', JSON.stringify(cart));
        else localStorage.removeItem('p3_active_cart');
    }

    function setScanMessage(message, type = '') {
        elements.scanStatus.textContent = message;
        elements.scanStatus.className = `scan-status${type ? ` ${type}` : ''}`;
    }

    function setCheckoutMessage(message, type = '') {
        elements.checkoutStatus.textContent = message;
        elements.checkoutStatus.className = `checkout-status${type ? ` ${type}` : ''}`;
    }

    function renderStores() {
        const stores = readArray('p3_saved_stores');
        const values = stores.length ? stores : ['My Store'];
        elements.posStore.innerHTML = values.map(store => `<option value="${escapeHtml(store)}">${escapeHtml(store)}</option>`).join('');
    }

    function renderCustomers(selectedId = elements.posCustomer.value) {
        customers = readArray('p3_saved_customers');
        elements.posCustomer.innerHTML = '<option value="">Choose a customer</option>' + customers.map(customer => `<option value="${escapeHtml(customer.id)}">${escapeHtml(customer.name)}</option>`).join('');
        if (selectedId && customers.some(customer => String(customer.id) === String(selectedId))) elements.posCustomer.value = String(selectedId);
        renderCustomerBalance();
    }

    function renderCustomerBalance() {
        const customer = customers.find(item => String(item.id) === elements.posCustomer.value);
        if (!customer) {
            elements.customerBalance.textContent = customers.length ? '' : 'No saved customers yet. Add one to attach this sale to a customer.';
            return;
        }
        const due = Number(customer.due || 0);
        const deposit = Number(customer.deposit || 0);
        elements.customerBalance.textContent = due > 0 ? `Outstanding balance: ${money(due)}` : deposit > 0 ? `Customer credit: ${money(deposit)}` : 'Customer account is balanced.';
    }

    function renderProducts() {
        products = buildProducts();
        const query = elements.productSearch.value.trim().toLowerCase();
        const filtered = products.filter(product => !query || `${product.name} ${product.category} ${product.barcode} ${product.caseBarcode}`.toLowerCase().includes(query));
        elements.productCount.textContent = `${filtered.length} item${filtered.length === 1 ? '' : 's'}`;
        elements.productGrid.innerHTML = filtered.length ? filtered.map(product => `
            <button class="product-card" type="button" data-product-id="${escapeHtml(product.id)}" aria-label="${product.requiresSetup ? `Set up ${escapeHtml(product.name)} before sale` : `Add ${escapeHtml(product.name)} to cart`}"${product.requiresSetup ? ' disabled title="Set price and stock in Stock Control before selling"' : ''}>
                <span class="product-name">${escapeHtml(product.name)}</span>
                <span class="product-meta"><span>${escapeHtml(product.category)}${product.stockQty === null ? '' : ` · ${product.stockQty} in stock`}</span><strong class="product-price">${product.requiresSetup ? 'Setup required' : money(product.price)}</strong></span>
            </button>`).join('') : '<div class="catalog-empty">No products found. Add a product in stock control or save a box barcode.</div>';
    }

    function renderCart() {
        const count = cart.reduce((sum, item) => sum + Math.max(0, Number(item.qty) || 0), 0);
        elements.cartCount.textContent = String(count);
        elements.emptyCart.classList.toggle('hidden', cart.length > 0);
        elements.cartLines.innerHTML = cart.map((item, index) => `
            <article class="cart-line">
                <div>
                    <div class="cart-line-name">${escapeHtml(item.name)}</div>
                    <div class="cart-line-sub">${money(item.price)} each</div>
                    <div class="line-controls">
                        <button class="qty-button" type="button" data-cart-action="decrease" data-cart-index="${index}" aria-label="Decrease ${escapeHtml(item.name)} quantity"><i class="fas fa-minus" aria-hidden="true"></i></button>
                        <span class="line-quantity">${Math.max(1, Number(item.qty) || 1)}</span>
                        <button class="qty-button" type="button" data-cart-action="increase" data-cart-index="${index}" aria-label="Increase ${escapeHtml(item.name)} quantity"><i class="fas fa-plus" aria-hidden="true"></i></button>
                        <button class="remove-line" type="button" data-cart-action="remove" data-cart-index="${index}" aria-label="Remove ${escapeHtml(item.name)}"><i class="fas fa-trash-alt" aria-hidden="true"></i></button>
                    </div>
                </div>
                <strong class="cart-line-total">${money(Number(item.price || 0) * Number(item.qty || 0))}</strong>
            </article>`).join('');
        persistCart();
        updateTotals();
    }

    function getTotals() {
        const subtotal = cart.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.qty || 0), 0);
        const total = subtotal;
        const cash = Math.max(0, Number(elements.cashPaid.value) || 0);
        const online = Math.max(0, Number(elements.onlinePaid.value) || 0);
        return { subtotal, total, cash, online, paid: cash + online, balance: cash + online - total };
    }

    function updateTotals() {
        const totals = getTotals();
        elements.totalValue.textContent = money(totals.total);
        const isOverpaid = totals.balance > 0.005;
        elements.balanceLabel.textContent = isOverpaid ? 'Change due' : 'Remaining';
        elements.balanceValue.textContent = money(Math.abs(totals.balance));
        elements.balanceValue.parentElement.classList.toggle('overpaid', isOverpaid);
    }

    function addProduct(product, quantity = 1) {
        const existing = cart.find(item => String(item.name || '').toLowerCase() === product.name.toLowerCase());
        if (existing) {
            existing.qty = Number(existing.qty || 0) + quantity;
            existing.price = Number(product.price || existing.price || 0);
            existing.stockItemId = product.stockItemId ?? existing.stockItemId;
        } else {
            cart.push({
                id: Math.floor(Date.now() + Math.random() * 1000),
                stockItemId: product.stockItemId ?? null,
                barcode: product.barcode || product.caseBarcode || '',
                name: product.name,
                price: Number(product.price || 0),
                qty: quantity
            });
        }
        renderCart();
        setScanMessage(`Added ${quantity} x ${product.name}.`, 'success');
    }

    function isInternationalBarcode(code) {
        return /^(?:\d{8}|\d{12,14})$/.test(code);
    }

    function normalizeOpenFoodFactsProduct(product) {
        const baseName = String(product?.product_name_en || product?.product_name || '').trim();
        if (!baseName) return null;

        const brand = String(product.brands || '').split(',')[0].trim();
        const quantity = String(product.quantity || '').trim();
        let name = brand && !baseName.toLowerCase().includes(brand.toLowerCase())
            ? `${brand} ${baseName}`
            : baseName;
        if (quantity && !name.toLowerCase().includes(quantity.toLowerCase())) name += ` (${quantity})`;
        return { name, category: 'Imported barcode product' };
    }

    async function importInternationalProduct(code) {
        if (!isInternationalBarcode(code)) {
            setScanMessage('This barcode is not a supported international EAN/UPC number. Add it to stock manually.', 'error');
            return;
        }
        if (pendingBarcodeLookups.has(code)) return;

        pendingBarcodeLookups.add(code);
        setScanMessage('Looking up this barcode in Open Food Facts…');
        let timeout;
        try {
            const controller = new AbortController();
            timeout = setTimeout(() => controller.abort(), 10000);
            const response = await fetch(`https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}.json?fields=product_name,product_name_en,brands,quantity`, {
                headers: { Accept: 'application/json' },
                signal: controller.signal
            });
            if (!response.ok) throw new Error(`Open Food Facts returned HTTP ${response.status}.`);
            const result = await response.json();
            if (result.status !== 1 || !result.product) {
                setScanMessage('No product was found for this barcode. Add it to stock manually.', 'error');
                return;
            }

            const importedProduct = normalizeOpenFoodFactsProduct(result.product);
            if (!importedProduct) {
                setScanMessage('The barcode was found, but its product name is missing. Add it to stock manually.', 'error');
                return;
            }

            const latestItems = readArray('p3_stock_items');
            const existing = latestItems.find(item =>
                [item.barcode, item.caseBarcode].some(barcode => String(barcode || '').trim() === code)
            );
            if (existing) {
                stockItems = latestItems;
                renderProducts();
                setScanMessage(`${existing.name} is already in stock.`, 'success');
                return;
            }

            const highestNumericId = latestItems.reduce((highest, item) => Math.max(highest, Number(item.id) || 0), 0);
            latestItems.push({
                id: Math.max(Date.now(), highestNumericId + 1),
                barcode: code,
                caseBarcode: '',
                unitsPerBox: 1,
                name: importedProduct.name,
                category: importedProduct.category,
                supplier: 'Open Food Facts',
                costPrice: 0,
                sellPrice: 0,
                qty: 0,
                lowStockThreshold: 0,
                importedFrom: 'openfoodfacts',
                updatedAt: new Date().toISOString()
            });
            localStorage.setItem('p3_stock_items', JSON.stringify(latestItems));
            stockItems = latestItems;
            renderProducts();
            setScanMessage(`${importedProduct.name} was added to stock. Set its selling price and quantity in Stock Control before selling.`, 'success');
        } catch (error) {
            console.error('Could not look up the international barcode.', error);
            setScanMessage(error.name === 'AbortError'
                ? 'The product lookup timed out. Check your connection and try again.'
                : 'Could not reach Open Food Facts. Check your connection and try again.', 'error');
        } finally {
            if (timeout) clearTimeout(timeout);
            pendingBarcodeLookups.delete(code);
        }
    }

    async function scanBarcode(value, fromCamera = false) {
        const code = String(value || '').trim().toLowerCase();
        if (!code) {
            setScanMessage('Scan or enter a barcode first.', 'error');
            return;
        }
        products = buildProducts();
        const product = products.find(item => item.barcode && item.barcode.toLowerCase() === code)
            || products.find(item => item.caseBarcode && item.caseBarcode.toLowerCase() === code);
        if (!product) {
            if (fromCamera) cameraIgnoredCode = code;
            await importInternationalProduct(code);
            if (!fromCamera) elements.posBarcodeInput.select();
            return;
        }
        if (product.requiresSetup) {
            if (fromCamera) cameraIgnoredCode = code;
            setScanMessage(`${product.name} is in stock but not ready to sell. Set its price and quantity in Stock Control.`, 'error');
            return;
        }
        playScanSound();
        const isBox = Boolean(product.caseBarcode && product.caseBarcode.toLowerCase() === code);
        if (fromCamera) {
            promptCameraQuantity(product, isBox ? product.unitsPerBox : 1);
            return;
        }
        addProduct(product, isBox ? product.unitsPerBox : 1);
        elements.posBarcodeInput.value = '';
        elements.posBarcodeInput.focus();
    }

    function promptCameraQuantity(product, defaultQty) {
        cameraPendingProduct = product;
        cameraPendingDefaultQty = Math.max(1, Number(defaultQty) || 1);
        elements.cameraQtyLabel.textContent = product.name;
        elements.cameraQtyInput.value = cameraPendingDefaultQty;
        elements.cameraQtyPanel.classList.remove('hidden');
        setScanMessage(`Found ${product.name}. Enter the quantity.`);
        elements.cameraQtyInput.focus();
        elements.cameraQtyInput.select();
    }

    function resumeCameraScan() {
        cameraPendingProduct = null;
        elements.cameraQtyPanel.classList.add('hidden');
        if (cameraStream) {
            setScanMessage('Ready for the next barcode.');
            startDetectLoop();
        }
    }

    function confirmCameraQuantity() {
        if (!cameraPendingProduct) return;
        const quantity = Number(elements.cameraQtyInput.value);
        if (!Number.isInteger(quantity) || quantity < 1) {
            setScanMessage('Enter a whole quantity of 1 or more.', 'error');
            elements.cameraQtyInput.focus();
            return;
        }
        addProduct(cameraPendingProduct, quantity);
        resumeCameraScan();
    }

    function updateCartLine(index, action) {
        const item = cart[index];
        if (!item) return;
        if (action === 'remove') cart.splice(index, 1);
        if (action === 'increase') item.qty = Number(item.qty || 0) + 1;
        if (action === 'decrease') {
            item.qty = Number(item.qty || 0) - 1;
            if (item.qty < 1) cart.splice(index, 1);
        }
        renderCart();
    }

    function openSheet(sheet) {
        [elements.customerForm, elements.recentPanel].forEach(panel => panel.classList.toggle('hidden', panel !== sheet));
        elements.sheetBackdrop.classList.toggle('hidden', !sheet);
    }

    function showCustomerForm(show) {
        openSheet(show ? elements.customerForm : null);
        if (show) elements.newCustomerName.focus();
    }

    function toggleRecentSales() {
        openSheet(elements.recentPanel.classList.contains('hidden') ? elements.recentPanel : null);
    }

    function normalizeId(value) {
        return String(value || '').replace(/\s/g, '').trim().toUpperCase();
    }

    function validateIdentity(type, value) {
        const identity = normalizeId(value);
        if (!identity) return 'An ID number or passport number is required.';
        if (type === 'passport') {
            return /^[A-Z0-9]{5,20}$/.test(identity) ? '' : 'Enter a passport number using 5 to 20 letters or numbers.';
        }
        if (!/^\d{13}$/.test(identity)) return 'A South African ID must contain exactly 13 digits.';
        const yearPart = Number(identity.slice(0, 2));
        const year = yearPart <= new Date().getFullYear() % 100 ? 2000 + yearPart : 1900 + yearPart;
        const month = Number(identity.slice(2, 4));
        const day = Number(identity.slice(4, 6));
        const birthDate = new Date(year, month - 1, day);
        if (birthDate.getFullYear() !== year || birthDate.getMonth() !== month - 1 || birthDate.getDate() !== day || birthDate > new Date()) {
            return 'The birth date in this South African ID is not valid.';
        }
        if (!['0', '1'].includes(identity[10])) return 'The citizenship digit in this South African ID is not valid.';
        const digits = [...identity].map(Number);
        const oddSum = digits.slice(0, 12).filter((_, index) => index % 2 === 0).reduce((sum, digit) => sum + digit, 0);
        const doubled = digits.slice(0, 12).filter((_, index) => index % 2 === 1).join('') * 2;
        const evenSum = String(doubled).split('').reduce((sum, digit) => sum + Number(digit), 0);
        return (10 - ((oddSum + evenSum) % 10)) % 10 === digits[12] ? '' : 'The South African ID checksum is invalid. Check the number against the document.';
    }

    function updateNewCustomerIdFeedback() {
        const type = elements.newCustomerIdType.value;
        const value = elements.newCustomerIdNumber.value;
        const message = validateIdentity(type, value);
        elements.newCustomerIdStatus.textContent = value.trim() ? (message || 'Identity number looks valid.') : '';
        elements.newCustomerIdStatus.dataset.state = value.trim() ? (message ? 'error' : 'success') : '';
        return message;
    }

    function saveCustomer() {
        const name = elements.newCustomerName.value.trim();
        if (!name) {
            elements.newCustomerName.focus();
            return;
        }
        const idType = elements.newCustomerIdType.value;
        const idNumber = normalizeId(elements.newCustomerIdNumber.value);
        const idError = validateIdentity(idType, idNumber);
        if (idError) {
            updateNewCustomerIdFeedback();
            elements.newCustomerIdNumber.focus();
            return;
        }
        const existing = customers.find(customer => customer.name.toLowerCase() === name.toLowerCase());
        const idOwner = customers.find(customer => normalizeId(customer.idNumber) === idNumber && (customer.idType || 'sa-id') === idType);
        if (idOwner && idOwner !== existing) {
            elements.newCustomerIdStatus.textContent = `This ID is already registered to ${idOwner.name}.`;
            elements.newCustomerIdStatus.dataset.state = 'error';
            elements.newCustomerIdNumber.focus();
            return;
        }
        let customer = existing;
        if (!customer) {
            customer = { id: Date.now(), name, idType, idNumber, phone: elements.newCustomerPhone.value.trim(), email: elements.newCustomerEmail.value.trim(), due: 0, deposit: 0, history: [] };
            customers.push(customer);
            localStorage.setItem('p3_saved_customers', JSON.stringify(customers));
        } else if (!existing.idNumber) {
            existing.idType = idType;
            existing.idNumber = idNumber;
            localStorage.setItem('p3_saved_customers', JSON.stringify(customers));
        }
        renderCustomers(customer.id);
        elements.newCustomerName.value = '';
        elements.newCustomerIdNumber.value = '';
        elements.newCustomerIdType.value = 'sa-id';
        elements.newCustomerIdStatus.textContent = '';
        elements.newCustomerPhone.value = '';
        elements.newCustomerEmail.value = '';
        showCustomerForm(false);
    }

    function updateCustomerLedger(customer, receipt) {
        const difference = receipt.paid - receipt.total;
        customer.due = Number(customer.due || 0) + Math.max(0, -difference);
        customer.deposit = Number(customer.deposit || 0) + Math.max(0, difference);
        if (customer.deposit > 0 && customer.due > 0) {
            const offset = Math.min(customer.deposit, customer.due);
            customer.deposit -= offset;
            customer.due -= offset;
        }
        customer.history = Array.isArray(customer.history) ? customer.history : [];
        customer.history.push({
            id: receipt.id,
            receiptRef: receipt.receiptRef,
            timestamp: receipt.timestamp,
            store: receipt.store,
            total: receipt.total,
            paid: receipt.paid,
            items: receipt.items
        });
    }

    function applyStockSale(items) {
        stockItems = readArray('p3_stock_items');
        items.forEach(sold => {
            if (sold.stockItemId === null || sold.stockItemId === undefined) return;
            const stock = stockItems.find(item => String(item.id) === String(sold.stockItemId));
            if (stock) {
                stock.qty = Math.max(0, Number(stock.qty || 0) - Number(sold.qty || 0));
                stock.updatedAt = new Date().toISOString();
            }
        });
        localStorage.setItem('p3_stock_items', JSON.stringify(stockItems));
    }

    async function completeSale() {
        if (!cart.length) {
            setCheckoutMessage('Add at least one product before completing the sale.', 'error');
            return;
        }
        const customer = customers.find(item => String(item.id) === elements.posCustomer.value);
        if (!customer) {
            setCheckoutMessage('Choose or add a customer for this receipt.', 'error');
            elements.posCustomer.focus();
            return;
        }

        const totals = getTotals();
        const items = cart.map(item => ({ ...item }));
        const existingSnapshots = readArray('p3_pos_snapshots');
        const duplicateReceipt = findSameDayDuplicateReceipt({
            client: customer.name,
            total: totals.total,
            items
        }, existingSnapshots);
        if (duplicateReceipt) {
            if (!window.confirm(buildDuplicateReceiptConfirmationMessage(customer.name, duplicateReceipt))) {
                setCheckoutMessage('Sale not saved.');
                return;
            }
        } else if (!window.confirm(buildNewReceiptConfirmationMessage(customer.name, items, totals.total))) {
            setCheckoutMessage('Sale not saved.');
            return;
        }
        const id = Date.now();
        const timestamp = new Date().toLocaleString();
        const createdAt = new Date().toISOString();
        const store = elements.posStore.value || 'My Store';
        let receiptRef;
        try {
            receiptRef = nextDailyReceiptReference();
        } catch (error) {
            console.error('Could not generate the POS receipt reference.', error);
            setCheckoutMessage(error.message, 'error');
            return;
        }
        const receipt = {
            id,
            receiptRef,
            createdAt,
            timestamp,
            store,
            client: customer.name,
            paid: totals.paid,
            total: totals.total,
            cash: totals.cash,
            online: totals.online,
            cartSnapshot: items,
            cashier: window.easyReceiptStaff?.name || '',
            image: ''
        };
        let shareUrlError = false;
        let shareUrlErrorMessage = '';
        let sharePayload = null;
        let shareUrl = '';
        try {
            sharePayload = buildReceiptSharePayload({ ...receipt, items, subtotal: totals.subtotal });
            shareUrl = buildReceiptShareUrl(receipt);
        } catch (error) {
            shareUrlError = true;
            shareUrlErrorMessage = error.message;
            console.error('Could not create the POS receipt link.', error);
        }

        const snapshots = readArray('p3_pos_snapshots');
        snapshots.push(receipt);
        localStorage.setItem('p3_pos_snapshots', JSON.stringify(snapshots));
        updateCustomerLedger(customer, { id, receiptRef, timestamp, store, total: totals.total, paid: totals.paid, items });
        localStorage.setItem('p3_saved_customers', JSON.stringify(customers));
        applyStockSale(items);

        cart = [];
        persistCart();
        renderCart();
        elements.cashPaid.value = '';
        elements.onlinePaid.value = '';
        updateTotals();
        renderCustomers(customer.id);
        renderProducts();
        renderRecentSales();

        if (sharePayload && !shareUrlError) {
            elements.completeSale.disabled = true;
            try {
                if (typeof window.easyReceiptPublishReceipt !== 'function') {
                    throw new Error('The receipt sharing service is unavailable.');
                }
                await window.easyReceiptPublishReceipt(sharePayload);
                receipt.shareUrl = shareUrl;
                localStorage.setItem('p3_pos_snapshots', JSON.stringify(snapshots));
                renderRecentSales();
            } catch (error) {
                shareUrlError = true;
                shareUrlErrorMessage = error.message;
                receipt.shareUrl = '';
                console.error('Could not publish the POS receipt link.', error);
            } finally {
                elements.completeSale.disabled = false;
            }
        }

        currentReceipt = { ...receipt, items, subtotal: totals.subtotal, change: Math.max(0, totals.balance), due: Math.max(0, -totals.balance) };
        renderPrintReceipt(currentReceipt);
        elements.printReceipt.classList.remove('hidden');
        setCheckoutMessage(shareUrlError
            ? `Sale completed for ${customer.name}. Receipt Ref ${receiptRef}; short link unavailable: ${shareUrlErrorMessage}`
            : `Sale completed for ${customer.name}. Receipt Ref ${receiptRef}.`);
    }

    function renderPrintReceipt(receipt) {
        const rows = receipt.items.map(item => `<tr><td>${escapeHtml(item.name)} × ${Number(item.qty || 0)}</td><td>${money(Number(item.price || 0) * Number(item.qty || 0))}</td></tr>`).join('');
        elements.printReceiptContent.innerHTML = `
            <div class="receipt-print-header"><h1>${escapeHtml(receipt.store)}</h1><p>Sales receipt</p><p>${escapeHtml(receipt.timestamp)}</p><p>Receipt Ref: ${escapeHtml(receipt.receiptRef || `ER-${receipt.id}`)}</p><p>Customer: ${escapeHtml(receipt.client)}</p></div>
            <table class="receipt-print-table"><thead><tr><th>Item</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
            <div class="receipt-print-total"><span>Total</span><span>${money(receipt.total)}</span></div>
            <p>Paid: ${money(receipt.paid)}${receipt.change ? ` · Change: ${money(receipt.change)}` : ''}</p>
            ${receipt.due ? `<p>Amount due: ${money(receipt.due)}</p>` : ''}
            <div id="posReceiptQr" class="pos-receipt-qr"></div><p class="pos-receipt-qr-note">Scan to view customer receipt</p>
            <p style="text-align:center;margin-top:22px">Thank you</p>`;
        try {
            if (!receipt.shareUrl) throw new Error('Receipt share link is unavailable.');
            if (typeof QRious !== 'function') throw new Error('QR code generator is unavailable.');
            const qr = new QRious({ element: document.createElement('canvas'), value: receipt.shareUrl, size: 200, level: 'L', padding: 12 });
            elements.printReceiptContent.querySelector('#posReceiptQr').appendChild(qr.canvas);
        } catch (error) {
            console.error('Could not generate the POS receipt QR code.', error);
            elements.printReceiptContent.querySelector('#posReceiptQr').textContent = receipt.shareUrl
                ? 'QR code unavailable. Please share the receipt link.'
                : 'Receipt link unavailable.';
        }
    }

    function renderRecentSales() {
        const snapshots = readArray('p3_pos_snapshots').slice(-4).reverse();
        elements.recentSales.innerHTML = snapshots.length ? snapshots.map(sale => `
            <button class="recent-sale" type="button" data-customer-name="${escapeHtml(sale.client || 'Customer')}" aria-expanded="false">
                <span class="recent-sale-main"><strong>${escapeHtml(sale.client || 'Customer')}</strong><span>${escapeHtml(sale.timestamp || '')}</span></span>
                <span class="recent-sale-amount"><strong>${money(sale.total)}</strong><i class="fas fa-chevron-down" aria-hidden="true"></i></span>
            </button>
            <div class="recent-customer-details hidden"></div>`).join('') : '<p class="recent-empty">Completed sales will appear here.</p>';
    }

    function getCustomerPurchases(customerName) {
        const key = String(customerName || '').trim().toLowerCase();
        const customer = readArray('p3_saved_customers').find(item => String(item.name || '').trim().toLowerCase() === key);
        const purchases = new Map();
        const addPurchase = (entry, itemList) => {
            const timestamp = entry.timestamp || '';
            const fallbackId = `${timestamp}|${entry.store || ''}|${entry.total || 0}`;
            const id = String(entry.id ?? fallbackId);
            const items = Array.isArray(itemList) ? itemList : [];
            const existing = purchases.get(id);
            if (existing) {
                if (!existing.items.length && items.length) existing.items = items;
                return;
            }
            purchases.set(id, {
                id,
                receiptRef: entry.receiptRef || `ER-${id}`,
                timestamp,
                store: entry.store || 'Store',
                total: Number(entry.total || 0),
                paid: Number(entry.paid || 0),
                items
            });
        };

        readArray('p3_pos_snapshots')
            .filter(entry => String(entry.client || '').trim().toLowerCase() === key)
            .forEach(entry => addPurchase(entry, entry.items || entry.cartSnapshot || entry.cart));
        (Array.isArray(customer?.history) ? customer.history : []).filter(entry => entry.type !== 'payment')
            .forEach(entry => addPurchase(entry, entry.items || entry.cartSnapshot || entry.cart));

        return [...purchases.values()].sort((left, right) => {
            const leftTime = Date.parse(left.timestamp) || 0;
            const rightTime = Date.parse(right.timestamp) || 0;
            return rightTime - leftTime;
        });
    }

    function renderCustomerPurchaseHistory(customerName) {
        const purchases = getCustomerPurchases(customerName);
        const customer = readArray('p3_saved_customers').find(item => String(item.name || '').trim().toLowerCase() === String(customerName || '').trim().toLowerCase());
        const lifetimeTotal = purchases.reduce((sum, purchase) => sum + purchase.total, 0);
        const purchaseDetails = purchases.length ? purchases.map(purchase => {
            const itemRows = purchase.items.length ? purchase.items.map(item => {
                const quantity = Number(item.qty || 0);
                const price = Number(item.price || 0);
                return `<div class="purchase-item"><span>${escapeHtml(item.name || 'Item')} <small>× ${quantity} at ${money(price)}</small></span><strong>${money(quantity * price)}</strong></div>`;
            }).join('') : '<p class="purchase-no-items">Item details were not saved for this receipt.</p>';
            return `
                <article class="customer-purchase">
                    <div class="purchase-heading"><span><strong>${escapeHtml(purchase.timestamp || 'Date unavailable')}</strong><small>${escapeHtml(purchase.store)}</small></span><strong>${money(purchase.total)}</strong></div>
                    <div class="purchase-items">${itemRows}</div>
                    <div class="purchase-payment"><span>Receipt Ref ${escapeHtml(purchase.receiptRef)}</span><span>Paid ${money(purchase.paid)}</span></div>
                </article>`;
        }).join('') : '<p class="purchase-no-items">No saved purchase history for this customer.</p>';
        const balance = customer ? `<span class="history-balance">${Number(customer.due || 0) > 0 ? `Balance due ${money(customer.due)}` : Number(customer.deposit || 0) > 0 ? `Store credit ${money(customer.deposit)}` : 'Account balanced'}</span>` : '';

        return `
            <div class="customer-history-heading"><span><strong>${escapeHtml(customerName)}</strong><small>${purchases.length} purchase${purchases.length === 1 ? '' : 's'} · lifetime ${money(lifetimeTotal)}</small></span>${balance}</div>
            <div class="customer-purchase-list">${purchaseDetails}</div>`;
    }

    async function startCamera() {
        if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
            setScanMessage('Camera scanning is not supported here. Use a USB or Bluetooth barcode scanner.', 'error');
            return;
        }
        prepareScanSound();
        elements.toggleCamera.disabled = true;
        try {
            cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
            elements.cameraPreview.srcObject = cameraStream;
            elements.cameraPanel.classList.remove('hidden');
            detector = new BarcodeDetector({ formats: ['code_128', 'ean_13', 'qr_code', 'upc_a', 'code_39'] });
            elements.toggleCamera.disabled = false;
            elements.toggleCamera.innerHTML = '<i class="fas fa-stop" aria-hidden="true"></i>';
            elements.toggleCamera.setAttribute('aria-label', 'Stop camera scanner');
            elements.toggleCamera.setAttribute('title', 'Stop camera scanner');
            elements.toggleCamera.setAttribute('aria-pressed', 'true');
            setScanMessage('Camera ready. Hold a barcode in view.');
            startDetectLoop();
        } catch (error) {
            stopCamera();
            setScanMessage('Camera access was blocked. Use a USB or Bluetooth barcode scanner.', 'error');
        }
    }

    function startDetectLoop() {
        const stream = cameraStream;
        const detect = async () => {
            if (!cameraStream || cameraStream !== stream || cameraPendingProduct) return;
            try {
                const matches = await detector.detect(elements.cameraPreview);
                if (matches.length && cameraStream === stream) {
                    const code = String(matches[0].rawValue || '').trim().toLowerCase();
                    if (code !== cameraIgnoredCode) {
                        elements.posBarcodeInput.value = matches[0].rawValue;
                        await scanBarcode(matches[0].rawValue, true);
                        if (cameraPendingProduct) return;
                    }
                    await new Promise(resolve => setTimeout(resolve, 1200));
                } else {
                    cameraIgnoredCode = '';
                }
            } catch (error) {
                console.warn('Camera barcode scan failed:', error);
            }
            if (cameraStream === stream && !cameraPendingProduct) requestAnimationFrame(detect);
        };
        detect();
    }

    function stopCamera() {
        if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
        cameraPendingProduct = null;
        cameraIgnoredCode = '';
        elements.cameraQtyPanel.classList.add('hidden');
        elements.cameraPreview.srcObject = null;
        elements.cameraPanel.classList.add('hidden');
        elements.toggleCamera.disabled = false;
        elements.toggleCamera.innerHTML = '<i class="fas fa-camera" aria-hidden="true"></i>';
        elements.toggleCamera.setAttribute('aria-label', 'Start camera scanner');
        elements.toggleCamera.setAttribute('title', 'Start camera scanner');
        elements.toggleCamera.setAttribute('aria-pressed', 'false');
    }

    function init() {
        renderStores();
        renderCustomers();
        renderProducts();
        renderCart();
        renderRecentSales();

        elements.posBarcodeInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                scanBarcode(elements.posBarcodeInput.value);
            }
        });
        elements.addBarcode.addEventListener('click', () => scanBarcode(elements.posBarcodeInput.value));
        elements.toggleCamera.addEventListener('click', () => {
            if (cameraStream) {
                stopCamera();
                setScanMessage('Camera stopped.');
            } else {
                startCamera();
            }
        });
        elements.cameraQtyConfirm.addEventListener('click', confirmCameraQuantity);
        elements.cameraQtySkip.addEventListener('click', resumeCameraScan);
        elements.cameraQtyInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); confirmCameraQuantity(); }
            if (event.key === 'Escape') resumeCameraScan();
        });
        elements.productSearch.addEventListener('input', renderProducts);
        elements.productGrid.addEventListener('click', event => {
            const button = event.target.closest('[data-product-id]');
            if (!button) return;
            const product = products.find(item => item.id === button.dataset.productId);
            if (product) addProduct(product);
        });
        elements.cartLines.addEventListener('click', event => {
            const button = event.target.closest('[data-cart-action]');
            if (button) updateCartLine(Number(button.dataset.cartIndex), button.dataset.cartAction);
        });
        elements.clearCart.addEventListener('click', () => {
            cart = [];
            renderCart();
            setCheckoutMessage('Cart cleared.');
        });
        [elements.cashPaid, elements.onlinePaid].forEach(input => input.addEventListener('input', updateTotals));
        elements.posCustomer.addEventListener('change', renderCustomerBalance);
        elements.showCustomerForm.addEventListener('click', () => showCustomerForm(elements.customerForm.classList.contains('hidden')));
        elements.showRecentSales.addEventListener('click', toggleRecentSales);
        elements.newCustomerIdNumber.addEventListener('input', updateNewCustomerIdFeedback);
        elements.newCustomerIdType.addEventListener('change', () => {
            const isPassport = elements.newCustomerIdType.value === 'passport';
            elements.newCustomerIdNumber.placeholder = isPassport ? 'Passport number' : '13-digit ID number';
            elements.newCustomerIdNumber.inputMode = isPassport ? 'text' : 'numeric';
            updateNewCustomerIdFeedback();
        });
        elements.sheetBackdrop.addEventListener('click', () => openSheet(null));
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && !elements.sheetBackdrop.classList.contains('hidden')) openSheet(null);
        });
        elements.saveCustomer.addEventListener('click', saveCustomer);
        elements.newCustomerName.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                saveCustomer();
            }
        });
        elements.completeSale.addEventListener('click', completeSale);
        elements.printReceipt.addEventListener('click', () => { if (currentReceipt) window.print(); });
        elements.recentSales.addEventListener('click', event => {
            const button = event.target.closest('[data-customer-name]');
            if (!button) return;
            const details = button.nextElementSibling;
            const opening = details.classList.contains('hidden');
            elements.recentSales.querySelectorAll('.recent-customer-details').forEach(panel => panel.classList.add('hidden'));
            elements.recentSales.querySelectorAll('[data-customer-name]').forEach(row => row.setAttribute('aria-expanded', 'false'));
            if (opening) {
                details.innerHTML = renderCustomerPurchaseHistory(button.dataset.customerName);
                details.classList.remove('hidden');
                button.setAttribute('aria-expanded', 'true');
            }
        });
        window.addEventListener('beforeunload', stopCamera);
    }

    document.addEventListener('DOMContentLoaded', init);
})();