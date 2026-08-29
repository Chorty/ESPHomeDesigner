import { installIgnorableRejectionHandler, isIgnorableWindowRejection } from '../js/utils/ignorable_rejections.js';

const PANEL_TAG_NAME = 'esphome-designer-panel';
const PANEL_IFRAME_ID = 'esphome-designer-panel-frame';
const HA_AUTH_MESSAGE_TYPE = 'esphome-designer-ha-auth';
const HA_HASS_GLOBAL_KEY = '__ESPHOME_DESIGNER_HASS__';
const EDITOR_URL = '/esphome-designer/editor/index.html';
const PANEL_LAYOUT_PROPERTIES = ['display', 'height', 'min-height'];

/**
 * @param {HTMLIFrameElement | null | undefined} iframe
 * @returns {boolean}
 */
export function iframeNeedsRehydration(iframe) {
    if (!iframe) {
        return true;
    }

    try {
        const frameLocation = iframe.contentWindow?.location?.href || '';
        if (frameLocation === 'about:blank') {
            return true;
        }

        const doc = iframe.contentDocument;
        if (!doc || doc.readyState === 'loading') {
            return false;
        }

        return !(
            doc.querySelector('.app-content')
            || doc.getElementById('canvasContainer')
            || doc.getElementById('canvas')
            || doc.getElementById('widgetPalette')
            || doc.getElementById('header-placeholder')
        );
    } catch {
        return false;
    }
}

/**
 * @param {unknown} reason
 * @returns {boolean}
 */
export function isIgnorableTransitionAbort(reason) {
    return isIgnorableWindowRejection(reason);
}

/**
 * @param {any} hass
 * @returns {string | null}
 */
function extractAccessToken(hass) {
    return (
        hass?.auth?.data?.access_token
        || hass?.connection?.options?.auth?.access_token
        || hass?.connection?._auth?.accessToken
        || null
    );
}

/**
 * @param {HTMLIFrameElement} iframe
 * @param {string | null} accessToken
 */
function syncIframeAuth(iframe, accessToken) {
    if (!accessToken) {
        return;
    }

    const payload = {
        type: HA_AUTH_MESSAGE_TYPE,
        accessToken,
    };
    const serialized = JSON.stringify(payload);
    iframe.name = serialized;

    try {
        iframe.contentWindow?.postMessage(payload, window.location.origin);
    } catch {
        // Ignore iframe timing races during initial navigation.
    }
}

installIgnorableRejectionHandler();

export class ESPHomeDesignerPanel extends HTMLElement {
    constructor() {
        super();
        this._rendered = false;
        this._iframe = null;
        this._hass = null;
        this._boundWake = () => {
            if (document.visibilityState === 'hidden') {
                return;
            }
            this._rehydrateIframeIfNeeded();
        };
        this._lifecycleHandlersAttached = false;
        this._panelLayoutStyleSnapshots = [];
    }

    set hass(value) {
        this._hass = value;
        try {
            window[HA_HASS_GLOBAL_KEY] = value;
        } catch {
            // Ignore global exposure failures in restricted runtimes.
        }
        this._syncAuth();
    }

    connectedCallback() {
        this._applyHostStyles();
        this._attachLifecycleHandlers();

        if (this._rendered) {
            this._rehydrateIframeIfNeeded();
            return;
        }

        this._rendered = true;
        this._mountFreshIframe();
    }

    disconnectedCallback() {
        this._detachLifecycleHandlers();
        this._restorePanelLayoutStyles();
    }

    _syncAuth() {
        if (!this._iframe) {
            return;
        }

        syncIframeAuth(this._iframe, extractAccessToken(this._hass));
    }

    _applyHostStyles() {
        this._applyPanelLayoutStyles();
        this.style.overflow = 'hidden';
    }

    _applyPanelLayoutStyles() {
        if (this._panelLayoutStyleSnapshots.length) {
            return;
        }

        // HA 2026.8 can render partial-panel-resolver as an inline, auto-height
        // element. Its child iframe then falls back to the browser's 150px
        // intrinsic height. Size only this panel's wrapper chain, and restore it
        // when the Designer panel is removed so other HA panels are unaffected.
        const containers = [
            this,
            this.closest('ha-panel-custom'),
            this.closest('partial-panel-resolver'),
        ].filter((element) => element instanceof HTMLElement);

        for (const element of containers) {
            const properties = Object.fromEntries(
                PANEL_LAYOUT_PROPERTIES.map((property) => [
                    property,
                    {
                        value: element.style.getPropertyValue(property),
                        priority: element.style.getPropertyPriority(property),
                    },
                ])
            );
            this._panelLayoutStyleSnapshots.push({ element, properties });

            element.style.setProperty('display', 'block', 'important');
            element.style.setProperty('height', '100vh', 'important');
            element.style.setProperty('height', '100dvh', 'important');
            element.style.setProperty('min-height', '0', 'important');
        }
    }

    _restorePanelLayoutStyles() {
        for (const { element, properties } of this._panelLayoutStyleSnapshots) {
            for (const [property, { value, priority }] of Object.entries(properties)) {
                if (value) {
                    element.style.setProperty(property, value, priority);
                } else {
                    element.style.removeProperty(property);
                }
            }
        }
        this._panelLayoutStyleSnapshots = [];
    }

    _createIframe() {
        const iframe = document.createElement('iframe');
        iframe.id = PANEL_IFRAME_ID;
        iframe.src = EDITOR_URL;
        iframe.title = 'ESPHome Designer';
        iframe.style.width = '100%';
        iframe.style.setProperty('height', '100vh', 'important');
        iframe.style.setProperty('height', '100dvh', 'important');
        iframe.style.border = '0';
        iframe.style.display = 'block';
        iframe.referrerPolicy = 'same-origin';
        iframe.addEventListener('load', () => this._syncAuth());
        return iframe;
    }

    _mountFreshIframe() {
        const iframe = this._createIframe();
        this.replaceChildren(iframe);
        this._iframe = iframe;
        this._syncAuth();
    }

    _rehydrateIframeIfNeeded() {
        if (!this._iframe || !this._iframe.isConnected) {
            this._mountFreshIframe();
            return;
        }

        if (iframeNeedsRehydration(this._iframe)) {
            this._mountFreshIframe();
            return;
        }

        this._syncAuth();
    }

    _attachLifecycleHandlers() {
        if (this._lifecycleHandlersAttached) {
            return;
        }

        document.addEventListener('visibilitychange', this._boundWake);
        window.addEventListener('focus', this._boundWake);
        window.addEventListener('pageshow', this._boundWake);
        this._lifecycleHandlersAttached = true;
    }

    _detachLifecycleHandlers() {
        if (!this._lifecycleHandlersAttached) {
            return;
        }

        document.removeEventListener('visibilitychange', this._boundWake);
        window.removeEventListener('focus', this._boundWake);
        window.removeEventListener('pageshow', this._boundWake);
        this._lifecycleHandlersAttached = false;
    }
}

if (!customElements.get(PANEL_TAG_NAME)) {
    customElements.define(PANEL_TAG_NAME, ESPHomeDesignerPanel);
}
