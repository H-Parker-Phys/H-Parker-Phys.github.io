/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** Formspree form ID (the part after /f/). Unset → contact form renders disabled. */
  readonly PUBLIC_FORMSPREE_ID?: string;
  /** GoatCounter site code (CODE in CODE.goatcounter.com). Unset → no analytics (default). */
  readonly PUBLIC_GOATCOUNTER_CODE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
