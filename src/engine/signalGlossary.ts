import { SIGNAL_METADATA, type SignalDomain, type SignalName } from './models.ts';

export interface SignalLearnMoreGuide {
  id: string;
  title: string;
  slug: string;
  signalName?: SignalName;
  domain: SignalDomain;
  defaultPointsLabel: string;
  triggerRule: string;
  summary: string;
  whyItMatters: string;
  whatToCheck: string[];
  benignFalsePositives: string;
}

interface SignalEducationEntry {
  slug: string;
  summary: string;
  whyItMatters: string;
  whatToCheck: string[];
  benignFalsePositives: string;
}

const SIGNAL_EDUCATION: Record<SignalName, SignalEducationEntry> = {
  fraud_history: {
    slug: 'prior-fraud-flags',
    summary:
      'This customer profile already has one or more confirmed fraud or policy-abuse flags from earlier return investigations.',
    whyItMatters:
      'Repeat offenders account for a disproportionate share of return losses. Prior confirmed abuse strongly elevates the likelihood that a new high-value or irregular return is intentional.',
    whatToCheck: [
      'Review prior analyst override notes and reason codes on earlier cases for this customer.',
      'Confirm whether previous flags were confirmed fraud (e.g., empty box or swap) vs. soft warnings.',
      'Verify whether the item category and return method mirror earlier incidents.',
    ],
    benignFalsePositives:
      'A single old flag caused by a resolved carrier mix-up or reversed manual decision on an otherwise long-standing account.',
  },
  suspicious_reason: {
    slug: 'suspicious-reason',
    summary:
      'The return reason matches a high-risk abuse classification such as wardrobing, counterfeit/wrong-item swap, or empty-box claim.',
    whyItMatters:
      'Certain return reason categories correlate directly with inventory loss where the merchant cannot resell returned stock or receives no merchandise back.',
    whatToCheck: [
      'Inspect intake notes, warehouse photos, and customer support transcripts tied to the claim.',
      'Cross-check outbound fulfillment weight and serial records against the claimed defect or missing item.',
      'Confirm whether the refund gate requires physical dock inspection before payout.',
    ],
    benignFalsePositives:
      'Rare fulfillment pick-pack errors where the warehouse genuinely shipped an incorrect SKU or damaged box.',
  },
  frequent_returner: {
    slug: 'frequent-returner',
    summary:
      'The customer returns a high percentage of their lifetime orders (50%+ across 5 or more orders, or 80%+ for severe abuse).',
    whyItMatters:
      'Persistently high return ratios erode margin through reverse-logistics costs and often indicate systematic wardrobing or habitual bracketing.',
    whatToCheck: [
      'Compare lifetime return ratio against average order value and net kept spend.',
      'Check whether returns concentrate in apparel/seasonal items or span multiple departments.',
      'Review whether returned items consistently pass restock inspection in sellable condition.',
    ],
    benignFalsePositives:
      'High-LTV fashion shoppers who frequently try sizing online but keep large net dollar volumes in pristine packaging.',
  },
  high_value: {
    slug: 'high-value-target',
    summary:
      'The total merchandise value on this return meets or exceeds the high-value risk threshold ($500+, or 3× threshold for elevated points).',
    whyItMatters:
      'High-ticket SKUs such as laptops, cameras, and luxury goods are primary targets for serial swapping, empty-box claims, and instant-refund exploitation.',
    whatToCheck: [
      'Require verified physical inspection and serial/IMEI confirmation before releasing funds.',
      'Check signature-on-delivery proof for both outbound shipment and return drop-off.',
      'Verify account tenure and prior order value consistency.',
    ],
    benignFalsePositives:
      'Legitimate warranty defects or buyer remorse from established customers with matching delivery and inspection proof.',
  },
  new_account: {
    slug: 'new-account-risk',
    summary:
      'The account was created less than 7 days prior to the return and has 2 or fewer lifetime orders.',
    whyItMatters:
      'Fraud rings routinely spin up throwaway accounts to bypass per-account velocity limits, exploit first-order promos, or execute hit-and-run high-value swaps.',
    whatToCheck: [
      'Check for linked accounts sharing the same device fingerprint, IP subnet, shipping address, or payment token.',
      'Verify whether the order used expedited shipping followed by an immediate return request.',
      'Confirm billing-to-shipping alignment and original payment rail.',
    ],
    benignFalsePositives:
      'Genuine first-time shoppers who ordered the wrong size or received a damaged shipment on their initial purchase.',
  },
  return_velocity: {
    slug: 'high-velocity-return',
    summary:
      'This customer submitted 3 or more return requests within a rolling 7-day window (5+ triggers the severe tier).',
    whyItMatters:
      'Sudden bursts of returns over a few days are a strong indicator of coordinated wardrobing after an event, rapid promo arbitrage, or an automated refund-abuse spree.',
    whatToCheck: [
      'Inspect the timestamps, SKUs, and order IDs of all returns filed by this customer in the last 7 days.',
      'Check if multiple returns originated from different stores or channels simultaneously.',
      'Verify whether instant refunds were already issued on earlier items in the burst.',
    ],
    benignFalsePositives:
      'Multiple items from a single large multi-item order being returned across separate RMA tickets.',
  },
  condition: {
    slug: 'opened-missing-packaging',
    summary:
      'The item was opened and returned without original packaging, or opened alongside a not-as-described/defect claim.',
    whyItMatters:
      'Missing factory seals, boxes, or accessories prevent restocking at full value and frequently accompany wardrobing or swapped used-for-new hardware.',
    whatToCheck: [
      'Review warehouse QC condition notes and intake photos for missing accessories or wear marks.',
      'Compare returned serial/model plate with outbound fulfillment logs.',
      'Verify whether policy allows restocking fees or requires denial for unsealed goods.',
    ],
    benignFalsePositives:
      'Outer shipping box damaged in transit or customer discarded inner packaging before discovering a genuine defect.',
  },
  abuse_category: {
    slug: 'high-abuse-category',
    summary:
      'The return contains merchandise in historically high-abuse categories (electronics, apparel, or jewelry).',
    whyItMatters:
      'Electronics carry high resale liquidity for swaps, while apparel and jewelry experience peak rates of wear-and-return wardrobing.',
    whatToCheck: [
      'Apply category-specific QC checks (serial scan for electronics, tag/odor/wear check for apparel).',
      'Weigh this baseline signal alongside stronger behavioral indicators rather than denying on category alone.',
    ],
    benignFalsePositives:
      'Everyday legitimate sizing exchanges or technical incompatibilities — this signal is low-weight by design and only risky when paired with other triggers.',
  },
  serial_swap_risk: {
    slug: 'serial-swap-risk',
    summary:
      'An electronics item valued at $200+ is being returned, carrying elevated risk of component or serial-number substitution.',
    whyItMatters:
      'Fraudsters replace new serialized hardware with broken, older-generation, or counterfeit units inside the original box before returning.',
    whatToCheck: [
      'Hold refund until warehouse intake scans and verifies the physical serial/IMEI against outbound records.',
      'Inspect tamper-evident factory seals and internal accessory weights.',
      'Check whether the customer previously returned similar electronics SKUs.',
    ],
    benignFalsePositives:
      'Legitimate electronics returns where the scanned serial matches the fulfilled unit cleanly at dock QC.',
  },
  wardrobing_pattern: {
    slug: 'wardrobing-pattern',
    summary:
      'Inspection detected removed retail tags or visible signs of wear on an opened item, even if the customer selected a benign return reason.',
    whyItMatters:
      'Wardrobing ("buy, wear once, return for full refund") leaves merchants with unsellable used inventory disguised as standard remorse returns.',
    whatToCheck: [
      'Confirm warehouse photos showing removed security tags, scuffs, makeup/fragrance, or laundering wear.',
      'Check time elapsed between delivery and return against weekend or holiday event timing.',
      'Review customer history for recurring apparel or seasonal event returns.',
    ],
    benignFalsePositives:
      'Tags accidentally detached during try-on when the garment shows zero wear and remains in brand-new condition.',
  },
  bracketing_abuse: {
    slug: 'bracketing-abuse',
    summary:
      'The customer purchased 3 or more size/color variants of the same product and returned most or all of them from the same order.',
    whyItMatters:
      'Excessive bracketing locks up high-demand seasonal inventory, inflates shipping/handling loss, and often precedes full-order wardrobing.',
    whatToCheck: [
      'Check whether the customer kept at least one variant or returned 100% of the bracketed items.',
      'Verify condition and intact tags across every returned variant.',
      'Review whether bracketing is a one-time fit issue or repeated across recent orders.',
    ],
    benignFalsePositives:
      'First-time buyers ordering adjacent sizes in footwear or tailoring who keep one item and promptly return the rest unworn.',
  },
  policy_window_gaming: {
    slug: 'policy-window-gaming',
    summary:
      'An opened return was initiated in the final 3 days of the return window, or the customer has 2+ prior late-window returns.',
    whyItMatters:
      'Timing returns right before policy expiration maximizes free usage of electronics, tools, or apparel before demanding a full refund.',
    whatToCheck: [
      'Compare delivery date vs. return initiation date and check how close it sits to the policy cutoff.',
      'Inspect item condition for extended-use wear marks.',
      'Check prior orders for a repeating pattern of day-27 to day-30 returns.',
    ],
    benignFalsePositives:
      'Gift purchases opened late or busy customers who genuinely forgot to initiate a return until a reminder email.',
  },
  cross_account_ring: {
    slug: 'device-mismatch',
    summary:
      'Multiple customer accounts are linked via a shared device fingerprint, IP, or address, or returns are hopped across 3+ distinct stores in 30 days.',
    whyItMatters:
      'Organized abusers and refund rings distribute activity across alias accounts and physical store locations to evade per-account caps and local store bans.',
    whatToCheck: [
      'Inspect all linked account IDs sharing the same device fingerprint or address for combined return volume.',
      'Check whether any linked sibling account already has denied returns or fraud flags.',
      'Compare store locations and timestamps for rapid cross-store return hopping.',
    ],
    benignFalsePositives:
      'Shared household devices (spouses/family members) or corporate purchasing accounts returning items legitimately.',
  },
  serial_returner_abuse: {
    slug: 'serial-returner',
    summary:
      'The account logged 6+ returns in the past 90 days or has returned 3+ consecutive orders in a row.',
    whyItMatters:
      'Consecutive return streaks indicate chronic policy exploitation rather than occasional fit or quality issues.',
    whatToCheck: [
      'Inspect the customer risk sparkline to see if risk scores are escalating across consecutive orders.',
      'Check net profit/kept merchandise ratio over the last 90 days.',
      'Consider store-credit-only remediation or account warning escalation per merchant policy.',
    ],
    benignFalsePositives:
      'Resellers or stylists operating under an approved B2B/VIP return agreement.',
  },
  refund_method_mismatch: {
    slug: 'refund-method-mismatch',
    summary:
      'The customer requested payout to a different payment rail (e.g., cash, alternate card, or gift card) than the original purchase method.',
    whyItMatters:
      'Diverting refunds away from the original payment source enables stolen-card cash-out, money laundering, and chargeback double-dipping.',
    whatToCheck: [
      'Require refund strictly back to the original payment tender unless verified expired/closed.',
      'Check whether the original order was paid with a potentially compromised card or third-party wallet.',
      'Confirm no active dispute exists on the original tender.',
    ],
    benignFalsePositives:
      'Gift recipients requesting store credit when the original purchaser paid with a credit card.',
  },
  ftid_carrier_anomaly: {
    slug: 'carrier-weight-anomaly',
    summary:
      'Carrier tracking flagged Fake Tracking ID (FTID) label tampering or a ≥35% drop between outbound shipment weight and return parcel weight.',
    whyItMatters:
      'FTID fraud manipulates return shipping labels so a lightweight decoy envelope scans as "delivered" near the warehouse, triggering automated refunds without returning goods.',
    whatToCheck: [
      'Compare outbound fulfillment weight vs. carrier intake scan weight on the return label.',
      'Verify the actual delivery street address and GPS scan against the merchant warehouse dock.',
      'Do not release funds until physical parcel contents are verified at dock receiving.',
    ],
    benignFalsePositives:
      'Partial multi-item return where only a lighter item from a multi-item outbound box is being sent back.',
  },
  friendly_fraud_chargeback: {
    slug: 'chargeback-double-dip',
    summary:
      'An active bank chargeback/dispute overlaps this return request, or the account has a history of prior chargebacks.',
    whyItMatters:
      'Issuing a merchant refund while a bank dispute is open causes a double-refund loss where the customer collects twice and may still keep the merchandise.',
    whatToCheck: [
      'Immediately freeze automated refund release while the payment processor dispute is open.',
      'Attach RMA tracking, delivery proof, and dispute reference ID to the chargeback representment packet.',
      'Verify prior chargeback outcomes on the customer profile.',
    ],
    benignFalsePositives:
      'Customer prematurely contacted their bank out of confusion and has already formally withdrawn the dispute in writing.',
  },
  instant_refund_abuse: {
    slug: 'instant-refund-abuse',
    summary:
      'An instant scan-based refund was requested without a verified carrier drop-off scan or on an account with prior instant-refund defaults.',
    whyItMatters:
      'Abusers exploit instant refunds by generating labels they never ship or dropping empty parcels to collect funds before warehouse inspection.',
    whatToCheck: [
      'Switch the refund gate from instant payout to "hold until warehouse physical inspection."',
      'Verify carrier physical acceptance weight rather than self-service kiosk scan.',
      'Review prior instant-refund defaults on the customer record.',
    ],
    benignFalsePositives:
      'Carrier scanner sync delay on a trusted customer where physical drop-off receipt is provided.',
  },
  promo_bundle_exploit: {
    slug: 'promo-bundle-exploit',
    summary:
      'The return sends back qualifying bundle items while attempting to retain a free gift, tiered spend discount, or promotional loyalty credit.',
    whyItMatters:
      'Promo arbitrage extracts unearned discounts or free merchandise by breaking bundle pricing rules through partial returns.',
    whatToCheck: [
      'Verify whether the free gift or bundled bonus item is included in the return parcel.',
      'Recalculate the refund amount deducting revoked tiered promo discounts or bonus credit.',
      'Check if the customer repeated similar promo-threshold returns on earlier orders.',
    ],
    benignFalsePositives:
      'Customer genuinely disliked one item in a bundle and accepts the adjusted prorated refund value.',
  },
  stolen_goods_return: {
    slug: 'stolen-goods-return',
    summary:
      'An Organized Retail Crime (ORC) theft alert triggered, or the return has no matching purchase record and no valid receipt.',
    whyItMatters:
      'Returning shoplifted merchandise for cash or store credit is a primary monetization channel for organized retail theft rings.',
    whatToCheck: [
      'Cross-reference SKU, store ID, and timestamp with Loss Prevention ORC alerts.',
      'Verify whether any original POS or e-commerce transaction exists for the tendered SKU.',
      'Escalate immediately to Asset Protection / Loss Prevention per store protocol.',
    ],
    benignFalsePositives:
      'Unlinked gift return where the original purchaser checked out as a guest under a different email/phone.',
  },
  receipt_fraud: {
    slug: 'receipt-fraud',
    summary:
      'Receipt metadata shows signs of tampering/forgery, duplicate reuse of the same receipt (2+ times), or an irregular high-value no-receipt return.',
    whyItMatters:
      'Reusing discarded receipts or forging PDF/thermal receipts lets fraudsters return stolen goods at full retail price.',
    whatToCheck: [
      'Verify the receipt transaction ID against the immutable POS ledger and prior return history.',
      'Check whether items on the receipt were already returned at another store.',
      'Inspect receipt formatting, register ID, and tender match.',
    ],
    benignFalsePositives:
      'Legitimate split return where a customer returns item #1 on Monday and item #2 from the same receipt on Friday (verify distinct line items).',
  },
  item_swap_detected: {
    slug: 'item-swap-detected',
    summary:
      'Dock inspection confirmed a serial/IMEI mismatch, counterfeit substitution, or wrong item returned in place of the fulfilled product.',
    whyItMatters:
      'Item swapping is direct, confirmed inventory theft where the merchant loses the genuine product and receives worthless or counterfeit stock.',
    whatToCheck: [
      'Compare warehouse intake photos and scanned serial/IMEI directly against outbound pick-pack logs.',
      'Preserve physical evidence and parcel packaging for potential dispute representment.',
      'Keep decision set to Deny and escalate repeat accounts to Fraud Operations.',
    ],
    benignFalsePositives:
      'Fulfillment mis-pick where the warehouse originally shipped the wrong item (check outbound weight and warehouse bin scan logs).',
  },
  empty_box_return: {
    slug: 'empty-box-return',
    summary:
      'Warehouse intake confirmed an empty or weighted-decoy box, or carrier transit weight dropped by ≥75% from outbound weight.',
    whyItMatters:
      'Empty-box returns attempt to obtain a full refund while keeping 100% of the merchandise.',
    whatToCheck: [
      'Review intake unboxing photos/video and scale reading from the receiving dock.',
      'Compare carrier acceptance scan weight against outbound shipping weight to rule out in-transit pilferage.',
      'Deny refund and document chain-of-custody evidence if a chargeback is filed later.',
    ],
    benignFalsePositives:
      'Carrier transit theft where the parcel left the customer at full weight but arrived tampered/empty at the warehouse.',
  },
  gift_card_unfunded_drain: {
    slug: 'gc-unfunded-drain',
    summary:
      'A gift card was loaded and activated with no payment tender recorded, and its balance was subsequently spent.',
    whyItMatters:
      'Unfunded activation-and-drain flows represent immediate 100% cash-equivalent loss, typically linked to POS insider collusion or register exploits.',
    whatToCheck: [
      'Freeze any remaining balance on the card immediately and audit the originating POS register log.',
      'Verify the activation employee ID, manager override record, and store CCTV timestamp.',
      'Escalate to Loss Prevention and Store Operations.',
    ],
    benignFalsePositives:
      'POS tender settlement lag where tender settled asynchronously under a separate batch ID (verify with treasury ledger before clearing).',
  },
  gc_activated_then_voided: {
    slug: 'gc-activated-then-voided',
    summary:
      'A gift card was activated at the register, and the underlying load transaction was voided afterward.',
    whyItMatters:
      'Activating a card before voiding the load lets bad actors walk away with a live balance while the register balances out to $0 tender.',
    whatToCheck: [
      'Check whether the gift card remained active or spent after the POS void timestamp.',
      'Audit the employee ID and manager approval code used on the void.',
      'Freeze the card ID and flag the originating terminal.',
    ],
    benignFalsePositives:
      'Cashier key-entry mistake immediately reversed while the card remained inactivated with $0 spent.',
  },
  gc_pos_offline_load: {
    slug: 'gc-pos-offline-load',
    summary:
      'A gift card load occurred while the POS register was in offline mode, bypassing real-time tender authorization.',
    whyItMatters:
      'Offline registers cannot validate card funds or central velocity caps in real time, creating a known insider and external fraud vector.',
    whatToCheck: [
      'Confirm whether the store experienced a verified network outage during the timestamp.',
      'Verify final settled tender once the register reconnected.',
      'Check if multiple high-value cards were loaded during the same offline window.',
    ],
    benignFalsePositives:
      'Documented store ISP outage with matching settled cash/card receipts upon register sync.',
  },
  gc_rapid_load_redeem: {
    slug: 'gc-rapid-load-redeem',
    summary:
      'A gift card was loaded and redeemed/spent within 15 minutes of activation.',
    whyItMatters:
      'Rapid load-and-drain minimizes the window for fraud controls or store managers to freeze fraudulent or unfunded cards.',
    whatToCheck: [
      'Verify whether the redemption occurred at the same store or online immediately after load.',
      'Cross-check tender settlement and whether the load employee matches the redemption context.',
    ],
    benignFalsePositives:
      'Customer buying a gift card at checkout and immediately applying it to a same-visit purchase or digital order.',
  },
  gc_excessive_manager_overrides: {
    slug: 'gc-excessive-overrides',
    summary:
      '3 or more manager overrides were recorded within 24 hours on gift card loads, voids, or tender bypasses.',
    whyItMatters:
      'Repeated override bursts suggest compromised manager credentials or internal collusion bypassing register controls.',
    whatToCheck: [
      'Audit all override timestamps and associated register IDs in the 24-hour window.',
      'Confirm with store leadership that the manager was physically on shift during those overrides.',
    ],
    benignFalsePositives:
      'High-volume corporate bulk gift-card purchase legitimately authorized by the store manager.',
  },
  gc_shift_end_load: {
    slug: 'gc-shift-end-load',
    summary:
      'A gift card was loaded within 15 minutes of the cashier shift closing window.',
    whyItMatters:
      'Closing-window transactions face less supervisory oversight and are a common timing pattern for register-skimming and unfunded card creation.',
    whatToCheck: [
      'Review register close-out variance and tender reconciliation for that shift.',
      'Check whether the card was spent rapidly after shift end.',
    ],
    benignFalsePositives:
      'Normal last-minute shopper purchasing a gift card before store closing with verified settled payment.',
  },
  gc_threshold_structuring: {
    slug: 'gc-threshold-structuring',
    summary:
      '3 or more gift cards were loaded just below the manager-approval dollar threshold within the same session or day.',
    whyItMatters:
      'Splitting a large amount into multiple sub-threshold loads deliberately evades mandatory manager review and AML/loss-prevention alerts.',
    whatToCheck: [
      'Sum total load value across all cards in the session and inspect card number sequence.',
      'Verify payment tender and customer/employee identifiers across the structured loads.',
    ],
    benignFalsePositives:
      'Legitimate holiday or employee-recognition buyer purchasing multiple identical denomination gift cards.',
  },
  gc_same_employee_collusion: {
    slug: 'gc-same-employee-collusion',
    summary:
      'The same employee ID executed load, activation, and redemption-related lifecycle events on the gift card.',
    whyItMatters:
      'Lack of separation of duties across the full gift card lifecycle is a classic internal theft indicator.',
    whatToCheck: [
      'Verify employee shift logs, register assignments, and whether a separate customer was present.',
      'Escalate to Loss Prevention if paired with offline mode, voids, or missing tender.',
    ],
    benignFalsePositives:
      'Small single-cashier store where one associate handles a customer buying and immediately using a card with verified tender.',
  },
  gc_suspended_canceled_sale: {
    slug: 'gc-suspended-canceled-sale',
    summary:
      'A gift card balance was materialized from a suspended or canceled POS sale transaction.',
    whyItMatters:
      'Suspending or canceling a sale while leaving an issued gift card active extracts store value without collecting payment.',
    whatToCheck: [
      'Confirm the underlying sale status in POS logs and immediately freeze active card balance.',
      'Audit associate and override logs for repeat suspended-sale patterns.',
    ],
    benignFalsePositives:
      'Register crash mid-tender where the customer re-paid on an adjacent terminal (verify linked replacement receipt).',
  },
  money_order_fraud: {
    slug: 'money-order-fraud',
    summary:
      'A money order instrument was flagged as counterfeit/altered, presented with a duplicate serial number, voided/stopped after issuance, or issued without matching payment tender.',
    whyItMatters:
      'Fraudulent money orders create immediate 100% cash-equivalent loss when honored for merchandise purchases or refunded into cash before clearinghouse rejection.',
    whatToCheck: [
      'Verify the money order serial number directly with the issuer (USPS, Western Union, MoneyGram) before releasing any merchandise or refund.',
      'Check physical security features (watermarks, security thread, microprinting) and inspect for altered dollar amounts or payee lines.',
      'Confirm whether the same serial number was already presented at another store or register, and escalate to Financial Crimes [ESC-308].',
    ],
    benignFalsePositives:
      'Issuer verification API timeout on a legitimately funded money order (confirm manually via issuer phone verification before clearing).',
  },
  money_order_structuring: {
    slug: 'money-order-structuring',
    summary:
      'Multiple money orders were purchased or redeemed within 24 hours below BSA/AML reporting thresholds, or a money-order purchase was rapidly returned demanding cash or an alternate payout rail.',
    whyItMatters:
      'Structuring splits funds across multiple money orders to evade $3,000/$10,000 AML recordkeeping, while rapid return-for-cash converts illicit or fraudulent instruments into clean cash.',
    whatToCheck: [
      'Aggregate all money order serials and dollar amounts tied to the customer, ID, or terminal over the last 24–72 hours.',
      'Enforce strict original-rail hold until money order clearing settles and refuse cash payout overrides.',
      'Refer repeat structuring or cash-out patterns to AML Compliance / Financial Crimes for SAR review [ESC-308].',
    ],
    benignFalsePositives:
      'Customer paying rent or tuition with two sequential verified money orders when a single instrument cap ($1,000) applies and no rapid cash return is requested.',
  },
  ml_feature_anomaly: {
    slug: 'ml-feature-anomaly',
    summary:
      'The 12-factor rule-based estimate (a fixed formula, not a trained model) scored ≥65% likelihood across payment gap, overrides, redemption delay, and employee/store risk features.',
    whyItMatters:
      'The combined estimate captures multi-factor combinations (e.g., high store risk + rapid redemption + override) even when individual rules look borderline.',
    whatToCheck: [
      'Inspect the top estimate contributors in the Decision Inspector to see which telemetry fields drove the score.',
      'Corroborate the top features against POS, carrier, or warehouse records before overriding.',
    ],
    benignFalsePositives:
      'Unusual store peak-season activity temporarily elevating store-level baseline risk features.',
  },
};

const CHIP_SLUG_TO_SIGNAL: Record<string, SignalName> = {
  'wardrobing-pattern': 'wardrobing_pattern',
  'wardrobing-reason': 'suspicious_reason',
  'opened-missing-packaging': 'condition',
  'high-abuse-category': 'abuse_category',
  'policy-window-gaming': 'policy_window_gaming',
  'high-velocity-return': 'return_velocity',
  'new-account-risk': 'new_account',
  'prior-fraud-flags': 'fraud_history',
  'item-swap-detected': 'item_swap_detected',
  'serial-swap-risk': 'serial_swap_risk',
  'empty-box-return': 'empty_box_return',
  'carrier-weight-anomaly': 'ftid_carrier_anomaly',
  'device-mismatch': 'cross_account_ring',
  'high-value-target': 'high_value',
  'swap-return-reason': 'suspicious_reason',
  'bracketing-abuse': 'bracketing_abuse',
  'serial-returner': 'serial_returner_abuse',
  'frequent-returner': 'frequent_returner',
  'promo-bundle-exploit': 'promo_bundle_exploit',
  'money-order-fraud': 'money_order_fraud',
  'money-order-structuring': 'money_order_structuring',
};

const TELEMETRY_CHIP_GUIDES: Record<string, SignalLearnMoreGuide> = {
  'tags-removed': {
    id: 'tags-removed',
    title: 'Tags Removed',
    slug: 'tags-removed',
    domain: 'return_abuse',
    defaultPointsLabel: 'Telemetry',
    triggerRule: 'Garment or retail security tags removed prior to return intake',
    summary:
      'Warehouse or store intake recorded that the manufacturer hangtags or anti-wardrobing security tags were detached before return.',
    whyItMatters:
      'Missing security tags are one of the clearest physical indicators of wear-and-return wardrobing on apparel and accessories.',
    whatToCheck: [
      'Verify intake photos showing missing tag fasteners or altered seals.',
      'Inspect the garment for wear marks, scent, or laundering alongside missing tags.',
    ],
    benignFalsePositives:
      'Tags inadvertently snapped off during try-on when the garment is visibly unworn and tags are enclosed in the parcel.',
  },
  'wear-detected': {
    id: 'wear-detected',
    title: 'Visible Wear Detected',
    slug: 'wear-detected',
    domain: 'return_abuse',
    defaultPointsLabel: 'Telemetry',
    triggerRule: 'Physical inspection noted signs of prior wear, scuffs, or usage',
    summary:
      'Quality control at intake observed physical evidence that the returned item was used or worn beyond normal indoor try-on.',
    whyItMatters:
      'Worn merchandise cannot be resold as new and indicates wardrobing abuse when filed as a full-refund return.',
    whatToCheck: [
      'Check dock QC notes and photos documenting scuffs, stains, creases, or missing hygiene liners.',
      'Compare days between delivery and return against typical event-usage windows.',
    ],
    benignFalsePositives:
      'Pre-existing floor-sample blemishes or transit damage documented by the customer immediately upon delivery.',
  },
  'serial-mismatch': {
    id: 'serial-mismatch',
    title: 'Serial / IMEI Mismatch',
    slug: 'serial-mismatch',
    domain: 'refund_fraud',
    defaultPointsLabel: 'Telemetry',
    triggerRule: 'Returned device serial/IMEI differs from the fulfilled outbound serial',
    summary:
      'The serial number or IMEI scanned from the returned unit does not match the serial recorded when the order shipped.',
    whyItMatters:
      'A confirmed serial mismatch is direct evidence of serial swapping — replacing a new item with an older, broken, or counterfeit unit.',
    whatToCheck: [
      'Verify outbound fulfillment scan logs to confirm the original serial was captured accurately.',
      'Compare photos of the returned device chassis serial label against the box sticker.',
    ],
    benignFalsePositives:
      'Fulfillment mis-scan during warehouse packing where the outbound serial record was entered incorrectly.',
  },
  'counterfeit-item': {
    id: 'counterfeit-item',
    title: 'Counterfeit / Wrong Item',
    slug: 'counterfeit-item',
    domain: 'refund_fraud',
    defaultPointsLabel: 'Telemetry',
    triggerRule: 'Dock QC flagged counterfeit merchandise or non-matching substituted item',
    summary:
      'Inspection determined that the returned merchandise is counterfeit or a different lower-value product substituted for the ordered SKU.',
    whyItMatters:
      'Counterfeit swaps cause direct inventory loss and risk contaminating restocked goods if not caught at dock QC.',
    whatToCheck: [
      'Review authenticity check photos (packaging, weight, serial engravings, brand markers).',
      'Retain physical unit and shipping label for dispute representment.',
    ],
    benignFalsePositives:
      'Supplier packaging refresh mistaken for counterfeit when SKU barcode and serial still match authorized inventory.',
  },
  'empty-box-confirmed': {
    id: 'empty-box-confirmed',
    title: 'Empty Box Confirmed',
    slug: 'empty-box-confirmed',
    domain: 'refund_fraud',
    defaultPointsLabel: 'Telemetry',
    triggerRule: 'Receiving dock confirmed empty return parcel or decoy filler',
    summary:
      'Warehouse staff opened the sealed return package and confirmed the ordered item was missing or replaced with weight filler.',
    whyItMatters:
      'Empty-box returns are a direct refund-fraud method aimed at keeping the merchandise while claiming a full refund.',
    whatToCheck: [
      'Compare carrier drop-off weight vs. dock receiving weight to rule out carrier transit theft.',
      'Attach unboxing documentation to the case record before denying.',
    ],
    benignFalsePositives:
      'Package tampered with in transit where carrier drop-off weight matched full outbound product weight.',
  },
  'multi-variant-bracketing': {
    id: 'multi-variant-bracketing',
    title: 'Multi-Variant Bracketing',
    slug: 'multi-variant-bracketing',
    domain: 'return_abuse',
    defaultPointsLabel: 'Telemetry',
    triggerRule: '3+ size or color variants returned from a single order',
    summary:
      'Multiple size or color variants of the same style from one order are being returned together.',
    whyItMatters:
      'Repeated multi-variant bracketing inflates shipping costs and depletes sellable inventory during peak seasons.',
    whatToCheck: [
      'Confirm whether the customer kept at least one variant and returned the rest in sellable condition.',
      'Check if this behavior repeats across multiple prior orders.',
    ],
    benignFalsePositives:
      'Occasional sizing uncertainty on unfamiliar brands where returned variants remain unworn with tags.',
  },
  'multi-unit-quantity': {
    id: 'multi-unit-quantity',
    title: 'Multi-Unit Quantity Return',
    slug: 'multi-unit-quantity',
    domain: 'return_abuse',
    defaultPointsLabel: 'Telemetry',
    triggerRule: '3 or more total units included in a flagged return request',
    summary:
      'A flagged return contains 3 or more units in a single request, amplifying financial exposure and potential bulk abuse.',
    whyItMatters:
      'Multi-unit flagged returns are common in bulk wardrobing, reselling liquidations, and structured gift-card abuse.',
    whatToCheck: [
      'Verify each line item quantity, condition, and individual serial/card ID at intake.',
      'Check if the bulk purchase used promotional discounts or threshold-splitting tactics.',
    ],
    benignFalsePositives:
      'Legitimate event or household multi-unit order cancelled/returned unopened.',
  },
};

/**
 * Returns a complete analyst-oriented 'Learn More' explanation for any SignalName
 * or abuse-tag chip slug (e.g., 'high-velocity-return', 'device-mismatch', 'return_velocity').
 */
export function getSignalLearnMoreGuide(
  signalOrChipKey: string,
  fallbackDetail?: string
): SignalLearnMoreGuide {
  const normalized = signalOrChipKey.trim().toLowerCase();

  // 1. Direct SignalName match
  if (normalized in SIGNAL_METADATA) {
    const sigName = normalized as SignalName;
    const meta = SIGNAL_METADATA[sigName];
    const edu = SIGNAL_EDUCATION[sigName];
    return {
      id: sigName,
      title: meta.label,
      slug: edu.slug,
      signalName: sigName,
      domain: meta.domain,
      defaultPointsLabel: `${meta.defaultPointsLabel} pts`,
      triggerRule: meta.triggerDescription,
      summary: edu.summary,
      whyItMatters: edu.whyItMatters,
      whatToCheck: edu.whatToCheck,
      benignFalsePositives: edu.benignFalsePositives,
    };
  }

  // 2. Telemetry-specific chip guide
  if (normalized in TELEMETRY_CHIP_GUIDES) {
    return TELEMETRY_CHIP_GUIDES[normalized];
  }

  // 3. Chip slug mapped to canonical SignalName
  const mappedSignal = CHIP_SLUG_TO_SIGNAL[normalized];
  if (mappedSignal) {
    const meta = SIGNAL_METADATA[mappedSignal];
    const edu = SIGNAL_EDUCATION[mappedSignal];
    return {
      id: normalized,
      title: meta.label,
      slug: normalized,
      signalName: mappedSignal,
      domain: meta.domain,
      defaultPointsLabel: `${meta.defaultPointsLabel} pts`,
      triggerRule: meta.triggerDescription,
      summary: edu.summary,
      whyItMatters: edu.whyItMatters,
      whatToCheck: edu.whatToCheck,
      benignFalsePositives: edu.benignFalsePositives,
    };
  }

  // 4. Reason-code fallback chip (e.g. reason-code:DEN-209)
  if (normalized.startsWith('reason-code:')) {
    const code = signalOrChipKey.slice('reason-code:'.length).toUpperCase();
    return {
      id: normalized,
      title: `Policy Reason Code ${code}`,
      slug: normalized,
      domain: code.startsWith('DEN-') || code.startsWith('ESC-') ? 'refund_fraud' : 'return_abuse',
      defaultPointsLabel: 'Policy code',
      triggerRule: `Triggered directly by flagged reason code ${code}`,
      summary:
        fallbackDetail ??
        `This return was tagged directly via policy reason code ${code} without granular signal telemetry.`,
      whyItMatters:
        'Flagged DEN-*, REV-*, and ESC-* reason codes represent standardized risk classifications used for audit trails, escalations, and downstream refund holds.',
      whatToCheck: [
        'Inspect the primary reason code and escalation description in the Decision Inspector.',
        'Verify customer order history and warehouse notes before overriding the policy action.',
      ],
      benignFalsePositives:
        'Manual overrides or legacy imported decisions where underlying signal details were not attached.',
    };
  }

  // 5. Generic safe fallback
  return {
    id: normalized,
    title: signalOrChipKey,
    slug: normalized,
    domain: 'core',
    defaultPointsLabel: 'Signal',
    triggerRule: 'Flagged by active fraud detection rules',
    summary:
      fallbackDetail ??
      'This risk signal contributed to the aggregate fraud score for this return request.',
    whyItMatters:
      'Multiple concurrent risk signals increase the probability of return abuse or refund fraud.',
    whatToCheck: [
      'Review the specific trigger detail on this return request.',
      'Check the customer risk sparkline and prior audit notes before making an override.',
    ],
    benignFalsePositives:
      'Isolated low-weight triggers on established accounts with clean delivery and dock QC records.',
  };
}
