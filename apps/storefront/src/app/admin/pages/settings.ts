import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { SettingsStore } from '../../core/settings.store';
import { AdminApi } from '../admin-api';
import {
  centsToDollars,
  dollarsToCents,
  errorText,
  keepUnsaved,
  keepUnsavedEach,
  linesToList,
  listToLines,
  nullable,
  refillForm,
  sameAmount,
  when,
} from '../admin-format';
import { AdminStatus, useAdminTitle } from '../admin-layout';
import type { AdminCollection, AllSettings, GarmentProfile, ShippingRuleRecord, SizeChartRow } from '../admin-types';
import { Actions, Confirm, Notices } from '../admin-ui';

export const SETTINGS_SECTIONS = [
  { key: 'storefront', label: 'Storefront' },
  { key: 'business', label: 'Business' },
  { key: 'policies', label: 'Policies' },
  { key: 'shipping', label: 'Shipping' },
  { key: 'pricing', label: 'Default prices' },
  { key: 'garments', label: 'Garments' },
  { key: 'checkout', label: 'Checkout' },
  { key: 'fulfillment', label: 'Fulfillment' },
  { key: 'social', label: 'Social links' },
  { key: 'analytics', label: 'Analytics' },
  { key: 'account', label: 'Your account' },
] as const;

type SectionKey = (typeof SETTINGS_SECTIONS)[number]['key'];

/** Where each policy appears in the store. */
const POLICY_PAGES: Record<string, { label: string; path: string }> = {
  shipping: { label: 'Shipping policy', path: '/shipping-returns' },
  returns: { label: 'Returns policy', path: '/shipping-returns' },
  privacy: { label: 'Privacy policy', path: '/privacy' },
  terms: { label: 'Terms of service', path: '/terms' },
  faq: { label: 'FAQ', path: '/faq' },
  sizeGuide: { label: 'Size guide text', path: '/size-guide' },
  contact: { label: 'Contact page text', path: '/contact' },
};

const STANDARD_SIZES = ['S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'];

interface RuleEdit {
  name: string;
  firstItem: string;
  additionalItem: string;
  groupBy: 'provider' | 'order';
  freeShippingEnabled: boolean;
  freeThreshold: string;
  providerFirst: string;
  providerAdditional: string;
  daysMin: string;
  daysMax: string;
}

interface PolicyFields {
  title: string;
  body: string;
  approved: boolean;
}

interface ProfileFields {
  profile: GarmentProfile | null;
  care: string;
  features: string;
}

@Component({
  selector: 'app-admin-settings',
  imports: [ReactiveFormsModule, FormsModule, RouterLink],
  templateUrl: './settings.html',
})
export class AdminSettings {
  private readonly api = inject(AdminApi);
  private readonly fb = inject(FormBuilder);
  private readonly confirm = inject(Confirm);
  private readonly notices = inject(Notices);
  private readonly publicSettings = inject(SettingsStore);
  private readonly status = inject(AdminStatus);
  protected readonly actions = inject(Actions);

  protected readonly sections = SETTINGS_SECTIONS;
  protected readonly section = toSignal(
    inject(ActivatedRoute).queryParamMap.pipe(
      map((p) => {
        const key = p.get('section');
        return (SETTINGS_SECTIONS.some((s) => s.key === key) ? key : 'storefront') as SectionKey;
      }),
    ),
    { requireSync: true },
  );

  protected readonly settings = rxResource({ stream: () => this.api.get<AllSettings>('/settings') });
  protected readonly rules = rxResource({ stream: () => this.api.get<ShippingRuleRecord[]>('/shipping-rules') });
  protected readonly collections = rxResource({ stream: () => this.api.get<AdminCollection[]>('/collections') });

  protected readonly s = computed(() => (this.settings.hasValue() ? this.settings.value() : null));
  protected readonly collectionList = computed(() => (this.collections.hasValue() ? this.collections.value() : []));

  // ---- Forms -------------------------------------------------------------------------

  protected readonly storefront = this.fb.nonNullable.group({
    storeName: ['', [Validators.required, Validators.maxLength(80)]],
    logoUrl: ['', [Validators.pattern(/^(https:\/\/\S+|\/assets\/[A-Za-z0-9/_\-.]+)$/)]],
    tagline: ['', [Validators.maxLength(160)]],
    heroHeading: ['', [Validators.maxLength(120)]],
    heroText: ['', [Validators.maxLength(400)]],
    utilityBarItems: [''],
    featuredCollectionId: [''],
  });

  protected readonly business = this.fb.nonNullable.group({
    legalName: ['', [Validators.maxLength(160)]],
    displayAddress: ['', [Validators.maxLength(300)]],
    contactEmail: ['', [Validators.email, Validators.maxLength(254)]],
    supportPhone: ['', [Validators.maxLength(40)]],
    supportHours: ['', [Validators.maxLength(160)]],
    responseTime: ['', [Validators.maxLength(160)]],
  });

  protected readonly checkout = this.fb.nonNullable.group({
    displayedPaymentMethods: [''],
    allowPromotionCodes: [false],
    collectPhone: [true],
    salesTaxReviewed: [false],
    checkoutSessionMinutes: [60, [Validators.required, Validators.min(30), Validators.max(1440)]],
  });

  protected readonly fulfillment = this.fb.nonNullable.group({
    printifySendsShippingNotifications: [false],
    mockRequireApproval: [true],
    mockNextSubmitOutcome: ['success' as 'success' | 'reject' | 'timeout'],
  });

  protected readonly analytics = this.fb.nonNullable.group({
    ga4MeasurementId: ['', [Validators.pattern(/^G-[A-Z0-9]{4,20}$/)]],
    metaPixelId: ['', [Validators.pattern(/^\d{6,20}$/)]],
    tiktokPixelId: ['', [Validators.pattern(/^[A-Z0-9]{10,30}$/)]],
  });

  protected readonly socialLinks = signal('');
  protected readonly sizePrices = signal<Record<string, string>>({});
  protected readonly sizeEntries = computed(() => Object.entries(this.sizePrices()));
  protected readonly fallbackPrice = signal('');

  // Policies
  protected readonly policyKeys = computed(() => Object.keys(this.s()?.policies ?? {}));
  protected readonly policyKey = signal('shipping');
  protected readonly policyTitle = signal('');
  protected readonly policyBody = signal('');
  protected readonly policyApproved = signal(false);
  protected readonly ownerNotes = computed(() => (this.policyBody().match(/\[OWNER:/g) ?? []).length);
  protected readonly policyPages = POLICY_PAGES;

  // Garments
  protected readonly profileIndex = signal(0);
  protected readonly profile = signal<GarmentProfile | null>(null);
  protected readonly profileCare = signal('');
  protected readonly profileFeatures = signal('');

  // Shipping rules
  protected readonly ruleEdits = signal<Record<string, RuleEdit>>({});

  // Account
  protected readonly password = this.fb.nonNullable.group({
    currentPassword: ['', [Validators.required]],
    newPassword: ['', [Validators.required, Validators.minLength(12), Validators.maxLength(256)]],
    confirmPassword: ['', [Validators.required]],
  });

  protected readonly when = when;
  protected readonly errorText = errorText;

  // What the edit fields were last filled with, so a reload can tell unsaved edits apart.
  private loadedSocial: string | undefined;
  private loadedSizePrices: Record<string, string> | undefined;
  private loadedFallback: string | undefined;
  private loadedPolicy: PolicyFields | undefined;
  private loadedProfile: ProfileFields | undefined;
  private loadedRules: Record<string, RuleEdit> | undefined;

  constructor() {
    useAdminTitle('Settings');
    // Filling runs untracked: switching policy or garment must not refill the other sections.
    effect(() => {
      const s = this.s();
      if (s) untracked(() => this.fill(s));
    });
    effect(() => {
      if (!this.rules.hasValue()) return;
      const rules = this.rules.value();
      untracked(() => this.fillRules(rules));
    });
  }

  /** Fills every section from the settings. Saving one section keeps unsaved edits in the others. */
  private fill(s: AllSettings): void {
    refillForm(this.storefront, {
      storeName: s.storefront.storeName,
      logoUrl: s.storefront.logoUrl ?? '',
      tagline: s.storefront.tagline,
      heroHeading: s.storefront.heroHeading,
      heroText: s.storefront.heroText,
      utilityBarItems: listToLines(s.storefront.utilityBarItems),
      featuredCollectionId: s.storefront.featuredCollectionId ?? '',
    });
    refillForm(this.business, {
      legalName: s.business.legalName ?? '',
      displayAddress: s.business.displayAddress ?? '',
      contactEmail: s.business.contactEmail ?? '',
      supportPhone: s.business.supportPhone ?? '',
      supportHours: s.business.supportHours ?? '',
      responseTime: s.business.responseTime ?? '',
    });
    refillForm(this.checkout, {
      displayedPaymentMethods: listToLines(s.checkout.displayedPaymentMethods),
      allowPromotionCodes: s.checkout.allowPromotionCodes,
      collectPhone: s.checkout.collectPhone,
      salesTaxReviewed: s.checkout.salesTaxReviewed,
      checkoutSessionMinutes: s.checkout.checkoutSessionMinutes,
    });
    refillForm(this.fulfillment, {
      printifySendsShippingNotifications: s.fulfillment.printifySendsShippingNotifications,
      mockRequireApproval: s.fulfillment.mockRequireApproval,
      mockNextSubmitOutcome: s.fulfillment.mockNextSubmitOutcome,
    });
    refillForm(this.analytics, {
      ga4MeasurementId: s.analytics.ga4MeasurementId ?? '',
      metaPixelId: s.analytics.metaPixelId ?? '',
      tiktokPixelId: s.analytics.tiktokPixelId ?? '',
    });

    const social = s.social.links.map((l) => `${l.label} | ${l.url}`).join('\n');
    this.socialLinks.set(keepUnsaved(this.socialLinks(), this.loadedSocial, social));
    this.loadedSocial = social;

    const prices: Record<string, string> = {};
    const sizes = [...new Set([...STANDARD_SIZES, ...Object.keys(s.pricing.defaultSizePrices)])];
    for (const size of sizes) prices[size] = centsToDollars(s.pricing.defaultSizePrices[size]);
    this.sizePrices.set(keepUnsavedEach(this.sizePrices(), this.loadedSizePrices, prices, sameAmount));
    this.loadedSizePrices = prices;
    const fallback = centsToDollars(s.pricing.fallbackPriceCents);
    this.fallbackPrice.set(keepUnsaved(this.fallbackPrice(), this.loadedFallback, fallback, sameAmount));
    this.loadedFallback = fallback;

    this.refreshPolicy();
    this.refreshProfile();
  }

  private fillRules(rules: ShippingRuleRecord[]): void {
    const edits: Record<string, RuleEdit> = {};
    for (const r of rules) {
      edits[r.id] = {
        name: r.name,
        firstItem: centsToDollars(r.firstItemCents),
        additionalItem: centsToDollars(r.additionalItemCents),
        groupBy: r.groupBy,
        freeShippingEnabled: r.freeShippingEnabled,
        freeThreshold: centsToDollars(r.freeShippingThresholdCents),
        providerFirst: centsToDollars(r.estimatedProviderFirstItemCents),
        providerAdditional: centsToDollars(r.estimatedProviderAdditionalItemCents),
        daysMin: r.estimatedDaysMin === null ? '' : String(r.estimatedDaysMin),
        daysMax: r.estimatedDaysMax === null ? '' : String(r.estimatedDaysMax),
      };
    }
    this.ruleEdits.set(keepUnsavedEach(this.ruleEdits(), this.loadedRules, edits));
    this.loadedRules = edits;
  }

  private async patch(key: string, body: unknown, message = 'Settings saved.'): Promise<boolean> {
    const result = await this.actions.run(key, this.api.patch(`/settings/${key}`, body), message);
    if (result === null) return false;
    this.settings.reload();
    this.publicSettings.reload();
    return true;
  }

  protected invalid(group: { get(name: string): { invalid: boolean; touched: boolean } | null }, name: string): boolean {
    const c = group.get(name);
    return !!c && c.invalid && c.touched;
  }

  // ---- Sections ------------------------------------------------------------------------

  protected async saveStorefront(): Promise<void> {
    if (this.storefront.invalid) return this.touch(this.storefront);
    const v = this.storefront.getRawValue();
    const items = linesToList(v.utilityBarItems);
    if (items.length > 4) {
      this.notices.error('The utility bar holds at most 4 items.');
      return;
    }
    await this.patch('storefront', {
      storeName: v.storeName.trim(),
      logoUrl: nullable(v.logoUrl),
      tagline: v.tagline.trim(),
      heroHeading: v.heroHeading.trim(),
      heroText: v.heroText.trim(),
      utilityBarItems: items,
      featuredCollectionId: v.featuredCollectionId || null,
    });
  }

  protected async saveBusiness(): Promise<void> {
    if (this.business.invalid) return this.touch(this.business);
    const v = this.business.getRawValue();
    await this.patch('business', {
      legalName: nullable(v.legalName),
      displayAddress: nullable(v.displayAddress),
      contactEmail: nullable(v.contactEmail),
      supportPhone: nullable(v.supportPhone),
      supportHours: nullable(v.supportHours),
      responseTime: nullable(v.responseTime),
    });
  }

  protected async saveCheckout(): Promise<void> {
    if (this.checkout.invalid) return this.touch(this.checkout);
    const v = this.checkout.getRawValue();
    await this.patch('checkout', {
      displayedPaymentMethods: linesToList(v.displayedPaymentMethods),
      allowPromotionCodes: v.allowPromotionCodes,
      collectPhone: v.collectPhone,
      salesTaxReviewed: v.salesTaxReviewed,
      checkoutSessionMinutes: Number(v.checkoutSessionMinutes),
    });
  }

  protected async saveFulfillment(): Promise<void> {
    await this.patch('fulfillment', this.fulfillment.getRawValue());
    this.status.reload();
  }

  protected async saveAnalytics(): Promise<void> {
    if (this.analytics.invalid) return this.touch(this.analytics);
    const v = this.analytics.getRawValue();
    await this.patch('analytics', {
      ga4MeasurementId: nullable(v.ga4MeasurementId),
      metaPixelId: nullable(v.metaPixelId),
      tiktokPixelId: nullable(v.tiktokPixelId),
    });
  }

  protected async saveSocial(): Promise<void> {
    const links: Array<{ label: string; url: string }> = [];
    for (const line of linesToList(this.socialLinks())) {
      const [labelPart, ...rest] = line.split('|');
      const url = rest.join('|').trim();
      if (!labelPart?.trim() || !/^https:\/\/\S+$/.test(url)) {
        this.notices.error(`Could not read "${line}". Use: Label | https://address`);
        return;
      }
      links.push({ label: labelPart.trim(), url });
    }
    if (links.length > 8) {
      this.notices.error('At most 8 links.');
      return;
    }
    await this.patch('social', { links });
  }

  protected setSizePrice(size: string, value: string): void {
    this.sizePrices.update((all) => ({ ...all, [size]: value }));
  }

  protected async savePricing(): Promise<void> {
    const prices: Record<string, number> = {};
    for (const [size, text] of Object.entries(this.sizePrices())) {
      if (!text.trim()) continue;
      const cents = dollarsToCents(text);
      if (cents === null || cents < 100) {
        this.notices.error(`${size}: enter a price of at least $1.00, or leave it empty.`);
        return;
      }
      prices[size] = cents;
    }
    const fallback = dollarsToCents(this.fallbackPrice());
    if (fallback === null || fallback < 100) {
      this.notices.error('Enter a fallback price of at least $1.00.');
      return;
    }
    await this.patch('pricing', { defaultSizePrices: prices, fallbackPriceCents: fallback }, 'Default prices saved. They apply to future imports only.');
  }

  // ---- Policies ------------------------------------------------------------------------

  /** Shows another policy for editing. */
  protected loadPolicy(key: string): void {
    this.policyKey.set(key);
    const fresh = this.policyFields(key);
    this.setPolicyFields(fresh);
    this.loadedPolicy = fresh;
  }

  /** Refills the policy shown after a reload, keeping unsaved edits to it. */
  private refreshPolicy(): void {
    const fresh = this.policyFields(this.policyKey());
    const current: PolicyFields = { title: this.policyTitle(), body: this.policyBody(), approved: this.policyApproved() };
    this.setPolicyFields(keepUnsaved(current, this.loadedPolicy, fresh));
    this.loadedPolicy = fresh;
  }

  private policyFields(key: string): PolicyFields {
    const p = this.s()?.policies[key];
    return { title: p?.title ?? '', body: p?.body ?? '', approved: p?.approved ?? false };
  }

  private setPolicyFields(f: PolicyFields): void {
    this.policyTitle.set(f.title);
    this.policyBody.set(f.body);
    this.policyApproved.set(f.approved);
  }

  protected async savePolicy(): Promise<void> {
    const key = this.policyKey();
    const title = this.policyTitle().trim();
    const body = this.policyBody().trim();
    if (!title || !body) {
      this.notices.error('A policy needs a title and some text.');
      return;
    }
    if (this.policyApproved() && this.ownerNotes() > 0) {
      const ok = await this.confirm.ask({
        title: 'Approve with owner notes still in the text?',
        message: `This policy still contains ${this.ownerNotes()} "[OWNER: …]" note(s). Customers will see them exactly as written.`,
        confirmLabel: 'Approve anyway',
        danger: true,
      });
      if (!ok) return;
    }
    await this.patch('policies', { [key]: { title, body, approved: this.policyApproved() } }, `${POLICY_PAGES[key]?.label ?? 'Policy'} saved.`);
  }

  // ---- Garments ------------------------------------------------------------------------

  /** Shows another garment for editing. */
  protected loadProfile(index: number): void {
    this.profileIndex.set(index);
    const fresh = this.profileFields(index);
    this.setProfileFields(fresh);
    this.loadedProfile = fresh;
  }

  /** Refills the garment shown after a reload, keeping unsaved edits to it. */
  private refreshProfile(): void {
    const fresh = this.profileFields(this.profileIndex());
    const current: ProfileFields = { profile: this.profile(), care: this.profileCare(), features: this.profileFeatures() };
    this.setProfileFields(keepUnsaved(current, this.loadedProfile, fresh));
    this.loadedProfile = fresh;
  }

  private profileFields(index: number): ProfileFields {
    const p = this.s()?.garmentProfiles[index];
    if (!p) return { profile: null, care: '', features: '' };
    const chart: SizeChartRow[] = p.sizeChart.length
      ? p.sizeChart.map((r) => ({ ...r }))
      : STANDARD_SIZES.map((size) => ({ size, widthIn: null, lengthIn: null, sleeveIn: null }));
    return { profile: { ...p, sizeChart: chart }, care: listToLines(p.careInstructions), features: listToLines(p.features) };
  }

  private setProfileFields(f: ProfileFields): void {
    this.profile.set(f.profile);
    this.profileCare.set(f.care);
    this.profileFeatures.set(f.features);
  }

  protected patchProfile(change: Partial<GarmentProfile>): void {
    this.profile.update((p) => (p ? { ...p, ...change } : p));
  }

  protected patchChart(index: number, field: 'widthIn' | 'lengthIn' | 'sleeveIn', value: string): void {
    this.profile.update((p) => {
      if (!p) return p;
      const chart = p.sizeChart.map((row, i) => (i === index ? { ...row, [field]: value } : row));
      return { ...p, sizeChart: chart };
    });
  }

  protected async saveProfile(): Promise<void> {
    const s = this.s();
    const edited = this.profile();
    if (!s || !edited) return;
    const updated: GarmentProfile = {
      ...edited,
      careInstructions: linesToList(this.profileCare()),
      features: linesToList(this.profileFeatures()),
      sizeChart: edited.sizeChart
        .map((r) => ({ size: r.size, widthIn: nullable(r.widthIn), lengthIn: nullable(r.lengthIn), sleeveIn: nullable(r.sleeveIn) }))
        // Rows with no measurements at all are dropped, so an empty chart stays empty.
        .filter((r) => r.widthIn || r.lengthIn || r.sleeveIn),
    };
    if (updated.verified && updated.sizeChart.length === 0) {
      this.notices.error('Enter the size chart before marking these specifications as verified.');
      return;
    }
    const profiles = s.garmentProfiles.map((p, i) => (i === this.profileIndex() ? updated : p));
    await this.patch('garmentProfiles', profiles, 'Garment specifications saved.');
  }

  // ---- Shipping ------------------------------------------------------------------------

  protected setRule(id: string, change: Partial<RuleEdit>): void {
    this.ruleEdits.update((all) => ({ ...all, [id]: { ...all[id], ...change } as RuleEdit }));
  }

  protected async saveRule(rule: ShippingRuleRecord): Promise<void> {
    const e = this.ruleEdits()[rule.id];
    if (!e) return;
    const money = (text: string, labelText: string, optional: boolean): number | null | undefined => {
      if (!text.trim()) return optional ? null : undefined;
      const cents = dollarsToCents(text);
      if (cents === null) {
        this.notices.error(`${labelText}: enter an amount such as 4.95.`);
        return undefined;
      }
      return cents;
    };
    const first = money(e.firstItem, 'First item', false);
    const additional = money(e.additionalItem, 'Each additional item', false);
    const threshold = money(e.freeThreshold, 'Free shipping threshold', true);
    const providerFirst = money(e.providerFirst, 'Printify first item cost', true);
    const providerAdditional = money(e.providerAdditional, 'Printify additional item cost', true);
    if ([first, additional, threshold, providerFirst, providerAdditional].includes(undefined)) {
      if (first === undefined || additional === undefined) this.notices.error('Enter both customer shipping charges.');
      return;
    }
    const days = (text: string): number | null => (text.trim() ? Math.round(Number(text)) : null);
    const body = {
      name: e.name.trim(),
      firstItemCents: first,
      additionalItemCents: additional,
      groupBy: e.groupBy,
      freeShippingEnabled: e.freeShippingEnabled,
      freeShippingThresholdCents: threshold,
      estimatedProviderFirstItemCents: providerFirst,
      estimatedProviderAdditionalItemCents: providerAdditional,
      estimatedDaysMin: days(e.daysMin),
      estimatedDaysMax: days(e.daysMax),
    };
    if (await this.actions.run('rule', this.api.patch(`/shipping-rules/${rule.id}`, body), 'Shipping rule saved.')) {
      this.rules.reload();
      this.publicSettings.reload();
    }
  }

  // ---- Account -------------------------------------------------------------------------

  protected async changePassword(): Promise<void> {
    if (this.password.invalid) return this.touch(this.password);
    const v = this.password.getRawValue();
    if (v.newPassword !== v.confirmPassword) {
      this.notices.error('The new passwords do not match.');
      return;
    }
    const ok = await this.actions.run(
      'password',
      this.api.post('/auth/change-password', { currentPassword: v.currentPassword, newPassword: v.newPassword }),
      'Password changed. Other signed-in sessions were signed out.',
    );
    if (ok) this.password.reset();
  }

  private touch(group: { markAllAsTouched(): void }): void {
    group.markAllAsTouched();
    this.notices.error('Some fields need attention before saving.');
  }
}
