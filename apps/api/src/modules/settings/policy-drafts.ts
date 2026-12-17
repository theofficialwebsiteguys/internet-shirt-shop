/**
 * DRAFT customer-facing policies.
 *
 * These are starting points only. Every page is `approved: false` until the owner reviews it,
 * confirms it matches the actual Printify provider terms and applicable law, and approves it in
 * Admin > Settings > Policies. Unapproved pages display a "draft" notice on the storefront and
 * block the launch checklist. Text in [OWNER: ...] brackets marks decisions the owner must make.
 *
 * Format: a small Markdown subset rendered safely by the storefront:
 *   "## Heading", blank-line separated paragraphs, "- " bullet lists.
 */

export interface PolicyContent {
  title: string;
  body: string;
  approved: boolean;
  updatedAt: string | null;
}

const draft = (title: string, body: string): PolicyContent => ({ title, body: body.trim(), approved: false, updatedAt: null });

export const DRAFT_POLICIES: Record<string, PolicyContent> = {
  shipping: draft(
    'Shipping Policy',
    `
## Made to order

Every shirt is printed after you place your order. Production is handled by our fulfillment partner, and your order ships directly from their facility. Items from the same order may ship separately and arrive on different days.

## Where we ship

We currently ship to addresses in the United States. [OWNER: confirm whether APO/FPO and US territory addresses are supported by your Printify provider.]

## Shipping charges

Shipping is calculated in your cart before checkout. The first shirt in an order ships for $4.95, and each additional shirt is charged at the additional-item rate shown in your cart. [OWNER: confirm the additional-item rate and any free-shipping threshold before launch.]

## Production and delivery times

[OWNER: enter typical production time and transit time after confirming them with your Printify provider.] Delivery estimates are not guarantees; carrier delays can occur, particularly during holidays.

## Tracking

When your order ships you will receive an email with your tracking number. You can also check your order at any time using the tracking link in your confirmation email or on our Track Order page.

## Address accuracy

Please check your shipping address carefully at checkout. Because orders go into production quickly, we may not be able to change an address after an order is placed. Contact us immediately if you notice a mistake.
`,
  ),
  returns: draft(
    'Returns and Refunds',
    `
## Damaged, defective or incorrect items

If your shirt arrives damaged, misprinted, defective, or is not the item you ordered, contact us within [OWNER: number of days, e.g. 30] days of delivery with your order number and a photo of the problem. We will send a replacement or issue a refund.

## Other returns

[OWNER: decide and describe your policy for non-defective items, such as size exchanges or change-of-mind returns. Printed-to-order products can still be eligible for returns; choose a policy you can support with your fulfillment provider and costs.]

## Lost packages

If tracking shows no movement for an extended period, or a package is marked delivered but has not arrived, contact us and we will work with the carrier and our fulfillment partner to resolve it.

## How refunds are issued

Approved refunds are returned to the original payment method. Your bank or card issuer may take several business days to post the refund to your account.

## Cancellations

Orders enter production quickly. If you need to cancel, contact us as soon as possible. We can cancel orders that have not yet been sent to production.
`,
  ),
  privacy: draft(
    'Privacy Policy',
    `
## Information we collect

When you place an order we collect your name, email address, shipping address, phone number (if provided) and the details of the items you purchase. We also collect basic technical information such as pages visited and the website that referred you, to understand which marketing is working.

## Payments

Payments are processed by Stripe. Your card details are entered on Stripe's secure checkout page and are never sent to or stored on our servers.

## Fulfillment

To print and ship your order, we share your name, shipping address, email address and phone number with our print-on-demand fulfillment partner and the shipping carriers they use.

## Email

We send transactional emails about your order, such as order confirmations and shipping updates. We do not add you to marketing lists without your permission.

## Cookies and analytics

We use your browser's local storage to remember your shopping cart. If analytics or advertising tools are enabled on this site, they are loaded only after you consent. We do not send your address or payment details to advertising platforms.

## Your choices

You can request access to, correction of, or deletion of your personal information by contacting us. [OWNER: review with legal counsel and add any disclosures required in your state or your customers' states.]

## Contact

Questions about this policy can be sent to the contact email listed on our Contact page.
`,
  ),
  terms: draft(
    'Terms and Conditions',
    `
## About us

This website is operated by [OWNER: business legal name]. Our products are printed to order and shipped by independent fulfillment partners.

## Orders and pricing

All prices are in US dollars. We reserve the right to refuse or cancel an order, for example if an item becomes unavailable or a price was displayed in error. If we cancel a paid order, we will refund you in full.

## Product appearance

Product images are representative. Garment colors may vary slightly from what you see on your screen, and print placement can vary slightly between garment sizes.

## Intellectual property

All designs, text and images on this website are owned by us or used with permission and may not be reproduced without written consent.

## Limitation of liability

To the fullest extent permitted by law, our liability for any claim relating to a product is limited to the amount you paid for that product.

## Governing law

[OWNER: specify the governing law and venue after review with legal counsel.]

## Changes

We may update these terms from time to time. The version posted on this page applies to orders placed after it is posted.
`,
  ),
  faq: draft(
    'Frequently Asked Questions',
    `
## How long will my order take?

Each shirt is printed to order, then shipped. You will receive an email with tracking information as soon as your order ships. See our Shipping Policy for current estimates.

## What shirts do you print on?

Our current shirts are printed on the Comfort Colors 1717, a heavyweight, garment-dyed, 100% ring-spun cotton T-shirt with a relaxed unisex fit.

## How do I choose a size?

See our Size Guide. The Comfort Colors 1717 has a relaxed unisex fit; if you prefer a closer fit, consider your usual size or one size down.

## Can I change or cancel my order?

Contact us as soon as possible. We can usually change or cancel an order before it is sent to production.

## How do I track my order?

Use the tracking link in your order confirmation or shipping email, or visit our Track Order page.

## What payment methods do you accept?

Payments are processed securely by Stripe. The payment methods available to you are shown on the checkout page.

## Do you ship outside the United States?

Not at this time.
`,
  ),
  sizeGuide: draft(
    'Size Guide',
    `
## Fit

The Comfort Colors 1717 is a relaxed unisex fit. Garment-dyed shirts are pre-shrunk, but cotton can still relax or shrink slightly; washing cold and drying low helps preserve the fit.

## How to measure

Lay a shirt that fits you well flat on a table. Measure width straight across the chest, one inch below the armholes. Measure length from the highest point of the shoulder to the bottom hem. Compare those measurements with the chart.

## Between sizes?

Choose your usual size for a relaxed fit, or size down for a closer fit.
`,
  ),
  contact: draft(
    'Contact Us',
    `
We're happy to help with sizing, order status, address changes and anything else related to your order. Include your order number if you have one so we can help faster.
`,
  ),
};
