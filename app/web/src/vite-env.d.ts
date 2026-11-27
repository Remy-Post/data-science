/// <reference types="vite/client" />

/** True in dev and in screenshot builds (VITE_STYLEGUIDE=1); false in the production build, so /styleguide is not shipped. */
declare const __STYLEGUIDE__: boolean;

/** Short commit of the build, or null when it cannot be known (see vite.config.ts). */
declare const __BUILD_COMMIT__: string | null;
