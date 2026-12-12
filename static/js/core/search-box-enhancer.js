(function () {
    'use strict';

    const EXISTING_WRAPPER_SELECTOR = [
        '.search-box',
        '.mf-search-box',
        '.corp-search-box',
        '.ind-search-box',
        '.qr-search-box',
        '.sr-search-wrapper',
        '.tx-search-block',
        '.ts-search-box',
        '.ci-scanners-search-box',
        '.ci-search-box',
        '.msc-search-wrap',
        '.msc-chips-search-wrap',
        '.mobile-search-input-wrap',
        '.chart-search-input-wrapper',
        '.wl-stocks-search-input-wrap'
    ].join(', ');

    const INLINE_FLEX_WRAPPERS = new Set([
        'search-box',
        'mf-search-box',
        'ts-search-box',
        'chart-search-input-wrapper'
    ]);

    const CLEAR_BTN_SELECTOR = [
        '.cd-search-clear-btn',
        '.corp-search-clear',
        '#indClearSearchBtn',
        '.qr-search-clear-btn',
        '.sr-search-clear',
        '.tx-search-clear',
        '.wl-stocks-search-clear',
        '.mobile-search-clear-btn',
        '.chart-search-clear-btn',
        '#mIndexChipsSearchClearBtn'
    ].join(', ');

    const EXISTING_ICON_SELECTOR = [
        '.cd-search-icon',
        '.corp-search-icon',
        '.ind-search-icon',
        '.qr-search-icon',
        '.ts-search-icon',
        '.tx-search-icon',
        '.ci-search-icon',
        '.chart-search-input-icon',
        '.wl-stocks-search-icon',
        '.msc-chips-search-icon'
    ].join(', ');

    const SEARCH_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>';
    const CLOSE_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

    const LEADING_ICON_CHAR_RE = /^[\u{1F50D}\u{1F50E}\u2315]\s*/u;
    const SEARCH_TEXT_RE = /(?:^|\b)(search|filter|find)\b/i;
    const SEARCH_IDENT_RE = /(?:^|[-_])(search|filter)(?:[-_]|$)|(?:SearchInput|FilterInput)$|^wl-input$/i;

    function isSearchInput(el) {
        if (!el || el.tagName !== 'INPUT') return false;
        if (el.readOnly || el.disabled || el.hasAttribute('data-no-search-enhance')) return false;

        const type = String(el.getAttribute('type') || 'text').toLowerCase();
        if (type !== 'text' && type !== 'search') return false;
        if (type === 'search') return true;

        const id = el.id || '';
        const cls = typeof el.className === 'string' ? el.className : '';
        if (SEARCH_IDENT_RE.test(id)) return true;
        if (cls.split(/\s+/).some(token => SEARCH_IDENT_RE.test(token))) return true;

        const placeholder = el.getAttribute('placeholder') || '';
        if (SEARCH_TEXT_RE.test(placeholder)) return true;

        const ariaLabel = el.getAttribute('aria-label') || '';
        return SEARCH_TEXT_RE.test(ariaLabel);
    }

    function hasExistingIcon(container, input) {
        if (container.querySelector(EXISTING_ICON_SELECTOR)) return true;
        const children = Array.from(container.children);
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (child === input || child.tagName === 'BUTTON') continue;
            const text = (child.textContent || '').trim();
            if (child.tagName === 'SVG' || child.querySelector('svg') || LEADING_ICON_CHAR_RE.test(text)) {
                return true;
            }
        }
        return false;
    }

    function shouldUseInlineClear(container) {
        for (const cls of INLINE_FLEX_WRAPPERS) {
            if (container.classList.contains(cls)) return true;
        }
        return false;
    }

    function stripPlaceholderEmoji(input) {
        const ph = input.getAttribute('placeholder');
        if (ph && LEADING_ICON_CHAR_RE.test(ph)) {
            input.setAttribute('placeholder', ph.replace(LEADING_ICON_CHAR_RE, ''));
        }
    }

    function syncContainerValueState(container, input) {
        if (!container || !input) return;
        const hasVal = Boolean(input.value && input.value.length > 0);
        container.classList.toggle('has-value', hasVal);
    }

    function attachClearPreventBlur(btn, container, input) {
        if (!btn || btn.dataset.cdClearBound === '1') return;
        btn.dataset.cdClearBound = '1';
        btn.addEventListener('mousedown', (e) => {
            e.preventDefault();
        });
        btn.addEventListener('click', () => {
            // Defer sync one tick so existing inline onclick handlers finish clearing input.value first.
            setTimeout(() => syncContainerValueState(container, input), 0);
        });
    }

    function findOrWrapContainer(input) {
        const parent = input.parentElement;
        if (!parent) return null;

        // Reuse existing dedicated search box containers
        const matchedAncestor = input.closest(EXISTING_WRAPPER_SELECTOR);
        if (matchedAncestor && matchedAncestor.contains(input)) {
            return matchedAncestor;
        }

        // Reuse relative inline containers like admin ext-logs-search wrapper (only 1 input + optional icon)
        if (
            parent.tagName === 'DIV' &&
            parent.style &&
            parent.style.position === 'relative' &&
            parent.querySelectorAll('input:not([type="hidden"])').length === 1
        ) {
            return parent;
        }

        // Otherwise create a clean non-intrusive inline-flex wrapper around only the input
        const wrapper = document.createElement('span');
        wrapper.className = 'cd-search-box cd-search-auto';

        const parentStyle = window.getComputedStyle(parent);
        const inputStyle = window.getComputedStyle(input);
        const inlineFlex = (input.style && input.style.flex) || '';
        const isFlexItem = inlineFlex || ((parentStyle.display === 'flex' || parentStyle.display === 'inline-flex') && parseFloat(inputStyle.flexGrow) > 0);
        const isFullWidth =
            input.style.width === '100%' ||
            parent.classList.contains('autocomplete-wrapper') ||
            parentStyle.display === 'grid' ||
            input.classList.contains('qr-industry-search-input') ||
            input.classList.contains('msc-multi-picker-search') ||
            input.classList.contains('msc-modal-input') ||
            input.id === 'admin-json-search' ||
            input.id === 'investment-scheme-search' ||
            input.id === 'sip-scheme-search';

        if (isFlexItem) {
            wrapper.classList.add('cd-search-auto-flex');
        } else if (isFullWidth) {
            wrapper.classList.add('cd-search-auto-full');
        }

        if (inputStyle.marginTop && parseFloat(inputStyle.marginTop) !== 0) {
            wrapper.style.marginTop = inputStyle.marginTop;
        }
        if (inputStyle.marginBottom && parseFloat(inputStyle.marginBottom) !== 0) {
            wrapper.style.marginBottom = inputStyle.marginBottom;
        }
        if (input.style && input.style.minWidth) {
            wrapper.style.minWidth = input.style.minWidth;
        }
        if (input.style && input.style.maxWidth) {
            wrapper.style.maxWidth = input.style.maxWidth;
        }

        parent.insertBefore(wrapper, input);
        wrapper.appendChild(input);
        input.classList.add('cd-search-auto-input');
        return wrapper;
    }

    function enhanceSearchInput(input) {
        if (!isSearchInput(input) || input.dataset.cdSearchEnhanced === '1') return;

        const container = findOrWrapContainer(input);
        if (!container) return;

        input.dataset.cdSearchEnhanced = '1';
        container.classList.add('cd-search-box');

        // 1. Ensure search icon on the left if not already present
        if (!hasExistingIcon(container, input)) {
            stripPlaceholderEmoji(input);
            const iconSpan = document.createElement('span');
            iconSpan.className = 'cd-search-icon';
            iconSpan.setAttribute('aria-hidden', 'true');
            iconSpan.innerHTML = SEARCH_SVG;
            container.insertBefore(iconSpan, input);
            container.classList.add('cd-search-has-left-icon');
        }

        // 2. Ensure close (x) button exists and uses unified hover/typing visibility rules
        let clearBtn = container.querySelector(CLEAR_BTN_SELECTOR);
        if (clearBtn) {
            clearBtn.classList.add('cd-search-clear-btn');
            attachClearPreventBlur(clearBtn, container, input);
        } else {
            clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'cd-search-clear-btn cd-search-clear-auto';
            clearBtn.setAttribute('aria-label', 'Clear search');
            clearBtn.setAttribute('title', 'Clear');
            clearBtn.innerHTML = CLOSE_SVG;

            if (shouldUseInlineClear(container)) {
                clearBtn.classList.add('cd-search-clear-inline');
                input.insertAdjacentElement('afterend', clearBtn);
            } else {
                clearBtn.classList.add('cd-search-clear-abs');
                container.classList.add('cd-search-has-clear-abs');
                if (window.getComputedStyle(container).position === 'static') {
                    container.style.position = 'relative';
                }
                input.insertAdjacentElement('afterend', clearBtn);
            }

            clearBtn.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            clearBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                input.value = '';
                syncContainerValueState(container, input);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Backspace' }));
                input.focus();
            });
        }

        // 3. Keep .has-value synced on typing, change, focus, hover, and init
        const sync = () => syncContainerValueState(container, input);
        input.addEventListener('input', sync);
        input.addEventListener('keyup', sync);
        input.addEventListener('change', sync);
        input.addEventListener('focus', sync);
        container.addEventListener('mouseenter', sync);
        sync();
    }

    function enhanceAllSearchInputs(root) {
        const scope = root && root.querySelectorAll ? root : document;
        if (scope.nodeType === 1 && scope.tagName === 'INPUT') {
            enhanceSearchInput(scope);
            return;
        }
        const inputs = scope.querySelectorAll('input');
        for (let i = 0; i < inputs.length; i++) {
            enhanceSearchInput(inputs[i]);
        }
    }

    function initSearchEnhancer() {
        enhanceAllSearchInputs(document);

        if (typeof MutationObserver === 'function' && document.body) {
            let scheduled = false;
            const pendingRoots = new Set();
            const flush = () => {
                scheduled = false;
                pendingRoots.forEach(node => {
                    if (node.isConnected) enhanceAllSearchInputs(node);
                });
                pendingRoots.clear();
            };

            const observer = new MutationObserver((mutations) => {
                for (let i = 0; i < mutations.length; i++) {
                    const added = mutations[i].addedNodes;
                    for (let j = 0; j < added.length; j++) {
                        const node = added[j];
                        if (node.nodeType === 1) {
                            if (node.tagName === 'INPUT' || node.querySelector('input')) {
                                pendingRoots.add(node);
                            }
                        }
                    }
                }
                if (pendingRoots.size > 0 && !scheduled) {
                    scheduled = true;
                    Promise.resolve().then(flush);
                }
            });

            observer.observe(document.body, { childList: true, subtree: true });
        }
    }

    window.enhanceAllSearchInputs = enhanceAllSearchInputs;
    window.enhanceSearchInput = enhanceSearchInput;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSearchEnhancer);
    } else {
        initSearchEnhancer();
    }
})();
