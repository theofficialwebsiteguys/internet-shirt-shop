import { isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, inject } from '@angular/core';
import type { AttributionInput, AttributionTouch } from '@iss/shared-types';

const FIRST_TOUCH_KEY = 'iss.attribution.first';
const LAST_TOUCH_KEY = 'iss.attribution.last';
const SESSION_KEY = 'iss.attribution.session';

const CLICK_IDS = ['gclid', 'fbclid', 'ttclid'] as const;
type ClickId = (typeof CLICK_IDS)[number];

/**
 * Marketing attribution for checkout. Only campaign parameters already present
 * in the URL are kept; nothing is read from or written to cookies, and no
 * third-party script is involved. First touch is recorded once per browser and
 * last touch is refreshed whenever a new campaign link brings someone back.
 */
@Injectable({ providedIn: 'root' })
export class Attribution {
  private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  /** Called once on startup, before the first navigation is handled. */
  capture(): void {
    if (!this.isBrowser) return;
    const touch = this.readTouch();
    if (!touch) return;
    if (!this.load(FIRST_TOUCH_KEY)) this.save(FIRST_TOUCH_KEY, touch);
    this.save(LAST_TOUCH_KEY, touch);
  }

  /** Attribution to send with a checkout, or undefined when there is nothing to report. */
  forCheckout(): AttributionInput | undefined {
    if (!this.isBrowser) return undefined;
    const firstTouch = this.load(FIRST_TOUCH_KEY);
    const lastTouch = this.load(LAST_TOUCH_KEY);
    if (!firstTouch && !lastTouch) return undefined;
    return {
      sessionKey: this.sessionKey(),
      ...(firstTouch ? { firstTouch } : {}),
      ...(lastTouch ? { lastTouch } : {}),
    };
  }

  private readTouch(): AttributionTouch | null {
    const url = new URL(location.href);
    const q = url.searchParams;
    const clickIdType = CLICK_IDS.find((id) => q.has(id));
    const referrer = document.referrer && !document.referrer.startsWith(url.origin) ? document.referrer : '';

    const touch: AttributionTouch = {
      ...this.field('utmSource', q.get('utm_source')),
      ...this.field('utmMedium', q.get('utm_medium')),
      ...this.field('utmCampaign', q.get('utm_campaign')),
      ...this.field('utmContent', q.get('utm_content')),
      ...this.field('utmTerm', q.get('utm_term')),
      ...this.field('referrer', referrer),
      landingPath: `${url.pathname}${url.search}`.slice(0, 500),
      ...(clickIdType ? { clickIdType: clickIdType as ClickId } : {}),
      at: new Date().toISOString(),
    };

    // A plain direct visit with no campaign and no referrer is not worth recording.
    const meaningful = Object.keys(touch).some((key) => key !== 'landingPath' && key !== 'at');
    return meaningful ? touch : null;
  }

  private field<K extends keyof AttributionTouch>(key: K, value: string | null): Partial<AttributionTouch> {
    return value ? ({ [key]: value.slice(0, 200) } as Partial<AttributionTouch>) : {};
  }

  private sessionKey(): string {
    let key = this.readString(SESSION_KEY);
    if (!key) {
      key = crypto.randomUUID();
      this.writeString(SESSION_KEY, key);
    }
    return key;
  }

  private load(key: string): AttributionTouch | undefined {
    const raw = this.readString(key);
    if (!raw) return undefined;
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as AttributionTouch) : undefined;
    } catch {
      return undefined;
    }
  }

  private save(key: string, touch: AttributionTouch): void {
    this.writeString(key, JSON.stringify(touch));
  }

  private readString(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private writeString(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Storage unavailable: attribution is best effort and never blocks checkout.
    }
  }
}
