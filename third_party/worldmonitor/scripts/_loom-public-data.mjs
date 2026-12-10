// Inputs supported by the local economic and environmental monitoring installation.
export const PUBLIC_DATA_SCOPE = 'economy-environment';
export const publicDataMode = () => process.env.LOOM_WM_DATA_SCOPE === PUBLIC_DATA_SCOPE;
const bundles = {
  canada:'Provincial-511 Toronto-Roads BC-Open511 Alberta-Emergency-Alert BC-Emergency-Info SaskAlert VIA-Rail-Live TTC-Alerts',
  climate:'Zone-Normals Anomalies Disasters Ocean-Ice CO2-Monitoring Reservoir-Levels',
  health:'Air-Quality Disease-Outbreaks VPD-Tracker Displacement IDMC-IDU-Displacement',
  'ecb-eu':'ECB-Short-Rates Yield-Curve-EU FSI-EU',
  'energy-sources':'GIE-Gas-Storage Gas-Storage-Countries JODI-Gas JODI-Oil Oil-Trade-Series OWID-Energy-Mix IEA-Oil-Stocks EIA-Petroleum IEA-Crisis-Policies SPR-Policies',
  'relay-backup':'WB-Indicators',
  'imf-extended':'IMF-Growth IMF-Labor IMF-External',
  'regional-energy':'petrobangla anp iccc fccc mem qatarenergy erb npa sonabhy zera doe anptl creg ursea fuelwatch oil111 osinergmin'.split(' ').map(id => 'Regional-Energy-' + id).join(' '),
  resilience:'Resilience-Static Food-Stocks',
  'resilience-energy-v2':'Low-Carbon-Generation Fossil-Electricity-Share Power-Losses',
  'resilience-recovery':'Fiscal-Space Reserve-Adequacy External-Debt Import-HHI Fuel-Stocks Reexport-Share Sovereign-Wealth',
  'static-ref-heavy':'Mineral-Production',
  'market-backup':'Crypto-Quotes Hyperliquid-Flow Stablecoin-Markets ETF-Flows Market-Correlation-Series China-Corporate-Disclosures China-Stock-Connect Gulf-Quotes Token-Panels Gold-ETF-Flows Gold-CB-Reserves SEC-CIK-Map SEC-8K-Stream',
  'yield-curves':'Yield-Curve-JP Yield-Curve-CA Yield-Curve-DE Yield-Curve-GB Yield-Curve-AU Yield-Curve-CH Yield-Curve-NO Yield-Curve-SE OECD-LT-Rates',
  macro:[
    'Education-Attainment National-Debt-Treasury Physical-Premiums BIS-Data CBR-Rates BoC-Valet StatCan-WDS China-Macro China-Release-Calendar China-Policy-Events BIS-Extended BLS-Series Eurostat Eurostat-HousePrices Eurostat-GovDebtQ Eurostat-IndProd IMF-Macro National-Debt FAO-FFPI WB-External-Debt BIS-LBS Capital-Flows FATF-Listing US-CPI US-Treasury-Par-Yield US-Interest-Rates World-CPI-IMF World-CPI-Eurostat World-CPI-JP World-CPI-AU SITC-Trade-MY',
    ...'PIHPS PBS DA CBSL SNIIM GIEWS ONAGRI NABC NSCKG STATKZ STATUZ MAGA OCPV SIMA MIT UCDA AMMAN TCB MADR FEWSSD FEWSSS FEWSYE FEWSHT TWMOA GEOSTAT PRICECATCHER MCBA CSO STATEC FOAGFRUIT FOAGEGG FOAGMILK CSBLV MAKSTAT NSOMN ODEPA STATCAN IBGE GASTAT'.split(' ').map(country => 'Food-' + country),
  ].join(' '),
};
export function publicSections(label, sections) {
  const allowed = new Set((bundles[label.toLowerCase()] ?? '').split(' '));
  return sections.filter(section => allowed.has(section.label));
}

export function checkPublicRead(keys, rows) {
  if (!Array.isArray(rows) || rows.length !== keys.length ||
      rows.some(row => !row || row.error != null || !(row.result === null || typeof row.result === 'string'))) {
    throw new Error('Incomplete Redis response for public data inputs');
  }
}
export const publicSignalKeys = new Set([
  'market:stocks-bootstrap:v1', 'market:commodities-bootstrap:v1', 'seismology:earthquakes:v1',
  'weather:alerts:v1', 'market:physical-divergence:v1', 'regulatory:actions:v1',
]);
export const publicSnapshotKeys = new Set([
  'intelligence:cross-source-signals:v1', 'economic:macro-signals:v1', 'economic:national-debt:v1',
  'economic:stress-index:v1', 'economic:eu-gas-storage:v1', 'economic:spr:v1', 'resilience:static:index:v1',
  'seed-meta:intelligence:cross-source-signals', 'seed-meta:economic:national-debt',
  'seed-meta:economic:eu-gas-storage', 'seed-meta:resilience:static',
]);

export async function callRegionalText({ systemPrompt, userPrompt }, maxTokens, temperature, validate) {
  const { callLoomText } = await import('../server/_shared/loom-text.ts');
  const result = await callLoomText('synthesize', {
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
    maxTokens, temperature, responseFormat:{type:'json_object'}, validate,
  }, 240_000);
  return result && { text: result.content, model: result.model, provider: result.provider };
}
