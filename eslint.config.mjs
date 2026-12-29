// Flat ESLint config (ESLint 9 + Next 16). Next 16 removed `next lint`, so we
// run the `eslint` CLI directly against the Next.js app in apps/web.
// `eslint-config-next/core-web-vitals` is a flat-config array bundling the
// @next/next, react, react-hooks, import and jsx-a11y rules plus the TS parser.
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

const config = [
  ...nextCoreWebVitals,
  {
    // The app's build output lives under apps/web (the base config only ignores
    // .next/out/build at the repo root).
    ignores: ["apps/web/.next/**", "apps/web/out/**", "apps/web/next-env.d.ts"]
  },
  {
    rules: {
      // react-hooks v7's new rule is intentionally noisy: it flags any
      // synchronous setState in an effect, including legitimate "reset derived
      // state on a dependency change" and mount-time init patterns used across
      // these client components. Keep it as a hint rather than a hard failure.
      "react-hooks/set-state-in-effect": "warn"
    }
  }
];

export default config;
