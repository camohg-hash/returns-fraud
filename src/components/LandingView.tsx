import {
  ArrowRight,
  Gauge,
  ListChecks,
  ShieldCheck,
  Webhook,
  FileClock,
  Sparkles,
  Users,
  Lock,
  KeyRound,
  Store,
  Inbox,
  Scale,
} from 'lucide-react';

/**
 * Public home page shown first to visitors who are not signed in.
 * "Sign in" and "Get started" open the normal sign-in page.
 */
export function LandingView({ onSignIn }: { onSignIn: () => void }) {
  return (
    <div className="relative min-h-screen overflow-x-hidden bg-black text-neutral-100 font-sans">
      {/* soft pink glow behind the first section */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[38rem] bg-[radial-gradient(ellipse_at_top,rgba(236,72,153,0.18),transparent_60%)]"
      />

      <header className="relative max-w-6xl mx-auto px-5 h-16 flex items-center justify-between">
        <Logo />
        <nav className="hidden md:flex items-center gap-7 text-sm text-neutral-400">
          <a href="#how" className="hover:text-white transition-colors">How it works</a>
          <a href="#features" className="hover:text-white transition-colors">Features</a>
          <a href="#security" className="hover:text-white transition-colors">Security</a>
          <a href="#developers" className="hover:text-white transition-colors">Developers</a>
        </nav>
        <button
          type="button"
          onClick={onSignIn}
          className="h-9 px-4 inline-flex items-center text-sm font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors cursor-pointer"
        >
          Sign in
        </button>
      </header>

      {/* ---- Hero ---- */}
      <section className="relative max-w-6xl mx-auto px-5 pt-10 pb-20 lg:pt-16 grid lg:grid-cols-[1.1fr_0.9fr] gap-12 items-start">
        <div className="min-w-0 lg:pt-8">
          <span className="inline-flex items-center gap-2 px-3 py-1 text-xs font-medium text-pink-300 bg-pink-500/10 border border-pink-500/30 rounded-full">
            <ShieldCheck size={13} aria-hidden="true" /> Returns fraud agent for online shops
          </span>
          <h1 className="mt-5 font-display text-4xl sm:text-5xl font-bold tracking-tight leading-[1.08] text-white">
            Stop return fraud
            <br />
            <span className="text-pink-500">before you refund.</span>
          </h1>
          <p className="mt-5 text-base sm:text-lg text-neutral-400 leading-relaxed max-w-xl">
            Tudu scores every return the moment it arrives from your returns app, explains why, and sends the risky
            ones to your team&apos;s review queue. Honest customers get their refund fast; abuse gets caught.
          </p>
          <ul className="mt-8 grid sm:grid-cols-3 gap-3 max-w-xl">
            {[
              { icon: Gauge, title: 'Instant score', text: 'Every return, in real time' },
              { icon: Scale, title: 'Clear reasons', text: 'See why each one was flagged' },
              { icon: Users, title: 'Your call', text: 'Your team makes the final decision' },
            ].map(({ icon: Icon, title, text }) => (
              <li key={title} className="p-3 bg-neutral-950/80 border border-neutral-800 rounded-lg">
                <Icon size={16} className="text-pink-500" aria-hidden="true" />
                <div className="mt-2 text-sm font-semibold text-white">{title}</div>
                <div className="text-xs text-neutral-500">{text}</div>
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={onSignIn}
              className="h-11 px-5 inline-flex items-center gap-2 text-sm font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors cursor-pointer"
            >
              Sign in <ArrowRight size={16} aria-hidden="true" />
            </button>
            <a
              href="#how"
              className="h-11 px-5 inline-flex items-center text-sm font-semibold text-white border border-neutral-700 rounded-md hover:border-neutral-400 transition-colors"
            >
              See how it works
            </a>
          </div>
        </div>

        <SampleDecision />
      </section>

      {/* ---- How it works ---- */}
      <section id="how" className="scroll-mt-16 border-t border-neutral-900 bg-neutral-950/40">
        <div className="max-w-6xl mx-auto px-5 py-20">
          <SectionTitle kicker="How it works" title="From return request to decision in seconds" />
          <ol className="mt-12 grid md:grid-cols-3 gap-5">
            {[
              {
                icon: Inbox,
                title: 'Returns arrive',
                text: 'Your returns app sends each return to Tudu through the API or a signed webhook. No manual entry.',
              },
              {
                icon: Gauge,
                title: 'Tudu scores the risk',
                text: 'Your shop’s rules check the customer’s history, timing, items and reason, then give a risk score: approve, review or deny.',
              },
              {
                icon: ListChecks,
                title: 'Your team decides',
                text: 'Low-risk returns go straight through. Risky ones land in the review queue with the reasons, notes and evidence.',
              },
            ].map(({ icon: Icon, title, text }, i) => (
              <li key={title} className="relative p-6 bg-black border border-neutral-800 rounded-xl">
                <span className="absolute top-5 right-5 font-mono text-xs text-neutral-600">0{i + 1}</span>
                <span className="inline-flex w-10 h-10 items-center justify-center rounded-lg bg-pink-500/10 border border-pink-500/30">
                  <Icon size={18} className="text-pink-500" aria-hidden="true" />
                </span>
                <h3 className="mt-4 font-display text-lg font-semibold text-white">{title}</h3>
                <p className="mt-2 text-sm text-neutral-400 leading-relaxed">{text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ---- Features ---- */}
      <section id="features" className="scroll-mt-16 border-t border-neutral-900">
        <div className="max-w-6xl mx-auto px-5 py-20">
          <SectionTitle kicker="Features" title="Everything your returns team needs" />
          <div className="mt-12 grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {[
              { icon: Gauge, title: 'Rules you control', text: 'Set thresholds and rules per shop, test them on sample returns, and see the history of every change.' },
              { icon: ListChecks, title: 'Review queue', text: 'Work through flagged returns with reasons, customer history, team notes and one-click decisions.' },
              { icon: ShieldCheck, title: 'Abuse & refund intel', text: 'Spot serial returners, wardrobing, empty-box and refund abuse, with alerts sent where your team works.' },
              { icon: Webhook, title: 'Live event hub', text: 'Follow returns and decisions as they happen, and send events to your own systems by webhook.' },
              { icon: FileClock, title: 'Audit trail', text: 'Every decision and change is recorded with who did it and when, ready to export.' },
              { icon: Sparkles, title: 'Evidence Studio', text: 'Create inspection guides and edit return photos with AI, and turn voice notes into text.' },
            ].map(({ icon: Icon, title, text }) => (
              <div key={title} className="group p-6 bg-neutral-950 border border-neutral-800 rounded-xl hover:border-pink-500/40 transition-colors">
                <Icon size={20} className="text-pink-500" aria-hidden="true" />
                <h3 className="mt-4 font-display text-base font-semibold text-white">{title}</h3>
                <p className="mt-2 text-sm text-neutral-400 leading-relaxed">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ---- Security ---- */}
      <section id="security" className="scroll-mt-16 border-t border-neutral-900 bg-neutral-950/40">
        <div className="max-w-6xl mx-auto px-5 py-20 grid lg:grid-cols-2 gap-12 items-center">
          <div>
            <SectionTitle kicker="Security" title="Built for teams that handle customer data" align="left" />
            <p className="mt-4 text-neutral-400 leading-relaxed">
              Each shop only sees its own returns. Every account is approved by the administrator before it can sign in,
              and staff join by invitation.
            </p>
          </div>
          <ul className="grid sm:grid-cols-2 gap-4">
            {[
              { icon: Users, title: 'Roles & approval', text: 'Store manager, analyst, support and member roles.' },
              { icon: Lock, title: 'Two-step sign-in', text: 'Authenticator codes for admins and staff.' },
              { icon: Store, title: 'Shop by shop', text: 'Every account and API key belongs to one shop.' },
              { icon: KeyRound, title: 'Protected secrets', text: 'Hashed passwords, encrypted secrets, HTTPS only.' },
            ].map(({ icon: Icon, title, text }) => (
              <li key={title} className="p-5 bg-black border border-neutral-800 rounded-xl">
                <Icon size={18} className="text-pink-500" aria-hidden="true" />
                <div className="mt-3 text-sm font-semibold text-white">{title}</div>
                <div className="mt-1 text-xs text-neutral-500 leading-relaxed">{text}</div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ---- Developers ---- */}
      <section id="developers" className="scroll-mt-16 border-t border-neutral-900">
        <div className="max-w-6xl mx-auto px-5 py-20 grid lg:grid-cols-2 gap-12 items-center">
          <div className="min-w-0">
            <SectionTitle kicker="Developers" title="One API call per return" align="left" />
            <p className="mt-4 text-neutral-400 leading-relaxed">
              Connect your returns app with a shop API key. Send a return, get back the decision, the risk score and the
              reasons. Batch scoring, signed webhooks and an OpenAPI document are included.
            </p>
          </div>
          <pre className="min-w-0 p-5 text-[12.5px] leading-relaxed font-mono text-neutral-300 bg-neutral-950 border border-neutral-800 rounded-xl overflow-x-auto">
            <span className="text-neutral-500"># score a return</span>
            {'\n'}curl -X POST /api/v1/returns/score \{'\n'}  -H <span className="text-pink-400">&quot;Authorization: Bearer rfa_live_…&quot;</span> \{'\n'}  -d <span className="text-pink-400">&apos;{'{'} &quot;request_id&quot;: &quot;R-1042&quot;, … {'}'}&apos;</span>
            {'\n\n'}
            <span className="text-neutral-500"># response</span>
            {'\n'}{'{'} <span className="text-emerald-400">&quot;decision&quot;</span>: {'{'}{'\n'}    <span className="text-emerald-400">&quot;action&quot;</span>: &quot;manual_review&quot;,{'\n'}    <span className="text-emerald-400">&quot;risk_score&quot;</span>: 72,{'\n'}    <span className="text-emerald-400">&quot;reason_codes&quot;</span>: [ … ] {'}'} {'}'}
          </pre>
        </div>
      </section>

      {/* ---- Call to action ---- */}
      <section className="border-t border-neutral-900">
        <div className="max-w-6xl mx-auto px-5 py-16">
          <div className="p-8 sm:p-10 rounded-2xl border border-pink-500/30 bg-[radial-gradient(ellipse_at_top_left,rgba(236,72,153,0.16),transparent_60%)] flex flex-col md:flex-row md:items-center md:justify-between gap-6">
            <div>
              <h2 className="font-display text-2xl font-bold text-white">Ready to protect your refunds?</h2>
              <p className="mt-2 text-sm text-neutral-400">Sign in, or create an account with your shop ID and wait for approval.</p>
            </div>
            <button
              type="button"
              onClick={onSignIn}
              className="h-11 px-5 inline-flex items-center gap-2 text-sm font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors shrink-0 cursor-pointer"
            >
              Get started <ArrowRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>

      <footer className="border-t border-neutral-900">
        <div className="max-w-6xl mx-auto px-5 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-neutral-500">
          <Logo />
          <div className="flex items-center gap-5">
            <a href="/privacy" className="hover:text-white transition-colors">Privacy Policy</a>
            <a href="/terms" className="hover:text-white transition-colors">Terms of Service</a>
            <span>© {new Date().getFullYear()} Tudu</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

function SectionTitle({ kicker, title, align = 'center' }: { kicker: string; title: string; align?: 'center' | 'left' }) {
  return (
    <div className={align === 'center' ? 'text-center max-w-2xl mx-auto' : ''}>
      <div className="text-xs font-semibold uppercase tracking-[0.18em] text-pink-500">{kicker}</div>
      <h2 className="mt-3 font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">{title}</h2>
    </div>
  );
}

function Logo() {
  return (
    <img
      src="/Tudu%20Pink%20Glow%20Logo.png"
      alt="Tudu"
      style={{ height: 56, width: 'auto' }}
      className="block mix-blend-lighten"
    />
  );
}

/** An example of what the team sees for a risky return (illustration only). */
function SampleDecision() {
  const reasons = ['Serial returner: 6 returns in 30 days', 'Item worn, tags removed', 'Return after a sale ended'];
  return (
    <div className="min-w-0 w-full max-w-md mx-auto lg:ml-auto">
      <div className="p-6 bg-neutral-950 border border-neutral-800 rounded-2xl shadow-2xl shadow-pink-500/10">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[11px] uppercase tracking-[0.16em] text-neutral-500">Return</div>
            <div className="mt-1 font-mono text-sm text-white">R-1042 · Silk dress</div>
          </div>
          <span className="px-2.5 py-1 text-[11px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-full">
            Manual review
          </span>
        </div>

        <div className="mt-6">
          <div className="flex items-baseline justify-between">
            <span className="text-xs text-neutral-400">Risk score</span>
            <span className="font-display text-3xl font-bold text-white">72</span>
          </div>
          <div className="mt-2 h-2 rounded-full bg-neutral-800 overflow-hidden">
            <div className="h-full w-[72%] rounded-full bg-gradient-to-r from-pink-500 to-amber-400" />
          </div>
        </div>

        <div className="mt-6 text-xs text-neutral-400">Why it was flagged</div>
        <ul className="mt-2 space-y-2">
          {reasons.map((r) => (
            <li key={r} className="flex items-center gap-2 text-sm text-neutral-200">
              <span className="w-1.5 h-1.5 rounded-full bg-pink-500 shrink-0" aria-hidden="true" />
              {r}
            </li>
          ))}
        </ul>

        <div className="mt-6 grid grid-cols-3 gap-2 text-xs font-semibold">
          <span className="h-9 inline-flex items-center justify-center rounded-md bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">Approve</span>
          <span className="h-9 inline-flex items-center justify-center rounded-md bg-amber-500/10 text-amber-300 border border-amber-500/30">Review</span>
          <span className="h-9 inline-flex items-center justify-center rounded-md bg-red-500/10 text-red-300 border border-red-500/30">Deny</span>
        </div>
      </div>
      <p className="mt-3 text-center text-[11px] text-neutral-600">Example only</p>
    </div>
  );
}
