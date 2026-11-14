/// <reference types="vite/client" />

/** True in dev and in screenshot builds (VITE_STYLEGUIDE=1); false in the production build, so /styleguide is not shipped. */
declare const __STYLEGUIDE__: boolean;
