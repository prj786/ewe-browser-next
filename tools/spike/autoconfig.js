// Phase 0 only: makes a stock Firefox load ewe/chrome (tools/spike/install.sh).
// Our own build loads the same module from a startup hook instead.
pref("general.config.filename", "ewe.cfg");
pref("general.config.obscure_value", 0);
pref("general.config.sandbox_enabled", false);
