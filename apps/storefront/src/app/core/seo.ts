import { DOCUMENT } from '@angular/common';
import { InjectionToken, Injectable, inject } from '@angular/core';
import { Meta, Title } from '@angular/platform-browser';

/**
 * Public origin of the storefront, used to build canonical and Open Graph URLs.
 * The server config fills this in from `APP_URL`; the browser reads its own origin.
 */
export const SITE_ORIGIN = new InjectionToken<string>('SITE_ORIGIN', {
  providedIn: 'root',
  factory: () => {
    const doc = inject(DOCUMENT);
    return doc.defaultView?.location.origin ?? '';
  },
});

export interface SeoTags {
  title: string;
  description?: string | null;
  /** Absolute or root-relative path this page should be canonical at. */
  path?: string;
  image?: string | null;
  /** Order tracking and checkout results must never be indexed. */
  noindex?: boolean;
  type?: 'website' | 'product' | 'article';
}

@Injectable({ providedIn: 'root' })
export class Seo {
  private readonly title = inject(Title);
  private readonly meta = inject(Meta);
  private readonly doc = inject(DOCUMENT);
  private readonly origin = inject(SITE_ORIGIN);

  private siteName = 'Internet Shirt Shop';

  /** Called once settings arrive so titles read "<page> | <store>". */
  setSiteName(name: string): void {
    this.siteName = name;
  }

  apply(tags: SeoTags): void {
    const fullTitle = tags.title ? `${tags.title} | ${this.siteName}` : this.siteName;
    this.title.setTitle(fullTitle);

    this.set('description', tags.description);
    this.setProperty('og:title', fullTitle);
    this.setProperty('og:description', tags.description);
    this.setProperty('og:type', tags.type ?? 'website');
    this.setProperty('og:site_name', this.siteName);
    this.setProperty('og:image', tags.image);
    this.set('twitter:card', tags.image ? 'summary_large_image' : 'summary');

    const canonical = tags.path ? `${this.origin}${tags.path}` : null;
    this.setProperty('og:url', canonical);
    this.setCanonical(tags.noindex ? null : canonical);

    if (tags.noindex) this.set('robots', 'noindex, nofollow');
    else this.meta.removeTag("name='robots'");
  }

  /**
   * Adds or replaces a JSON-LD block. Angular templates strip `<script>`, so
   * structured data has to be written into the head directly. Values are passed
   * through `JSON.stringify`, which escapes anything that could close the tag.
   */
  setJsonLd(id: string, data: unknown | null): void {
    const elementId = `ld-${id}`;
    const existing = this.doc.getElementById(elementId);
    if (!data) {
      existing?.remove();
      return;
    }
    const script = existing ?? this.doc.createElement('script');
    script.id = elementId;
    script.setAttribute('type', 'application/ld+json');
    script.textContent = JSON.stringify(data);
    if (!existing) this.doc.head.appendChild(script);
  }

  private set(name: string, content: string | null | undefined): void {
    if (content) this.meta.updateTag({ name, content });
    else this.meta.removeTag(`name='${name}'`);
  }

  private setProperty(property: string, content: string | null | undefined): void {
    if (content) this.meta.updateTag({ property, content }, `property='${property}'`);
    else this.meta.removeTag(`property='${property}'`);
  }

  private setCanonical(href: string | null): void {
    const head = this.doc.head;
    let link = head.querySelector<HTMLLinkElement>("link[rel='canonical']");
    if (!href) {
      link?.remove();
      return;
    }
    if (!link) {
      link = this.doc.createElement('link');
      link.setAttribute('rel', 'canonical');
      head.appendChild(link);
    }
    link.setAttribute('href', href);
  }
}
