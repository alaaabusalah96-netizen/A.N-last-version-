import fs from 'fs';
import path from 'path';
const read = (p: string) => fs.readFileSync(path.resolve(p), 'utf8');
let failed = 0;
function check(name: string, ok: boolean) { console.log(`${ok ? '[PASS]' : '[FAIL]'} ${name}`); if (!ok) failed++; }
const ui = read('src/components/assets/FixedAssetsWorkspace.tsx');
const app = read('src/App.tsx'); const nav = read('src/lib/navAccess.ts'); const side = read('src/components/shell/AppSidebar.tsx');
const routes = read('src/server/routes/fixedAssetRoutes.ts'); const appS = read('src/server/app.ts');
check('FU1 screen is wired in App for the assets section', app.includes("activeNav === 'assets'") && app.includes('<FixedAssetsWorkspace'));
check('FU2 menu entry shown only with assets:read', nav.includes("assets: ['assets:read']") && side.includes("canAccessNav('assets'"));
check('FU3 screen uses apiFetch only', ui.includes('apiFetch(') && !/[^i]fetch\(/.test(ui.replace(/apiFetch\(/g, '')));
check('FU4 screen calls classes, assets, runs, preview and run APIs', ['/api/fixed-assets/classes', '/api/fixed-assets?', '/api/fixed-assets/runs', '/api/fixed-assets/depreciation/preview', '/api/fixed-assets/depreciation/run'].every((x) => ui.includes(x)));
check('FU5 forms gated: create by assets:write, post run by assets:depreciate', ui.includes("includes('assets:write')") && ui.includes("includes('assets:depreciate')") && ui.includes('canWrite &&') && ui.includes('canDepr &&'));
check('FU6 no default life, rate or convention is prefilled', ui.includes("usefulLifeMonths: ''") && ui.includes("startConvention: ''") && ui.includes('اصطلاح البداية (إلزامي)'));
check('FU7 post button disabled until a preview exists and when already posted', ui.includes('!preview') && ui.includes('preview.alreadyPosted'));
check('FU8 routes mounted at /api/fixed-assets and every route checks a permission', appS.includes("'/api/fixed-assets'") && (routes.match(/assertPermission\(/g) || []).length >= 8);
check('FU9 class account pickers use the type rules (asset, asset/liability, expense)', ui.includes("optAcc(['asset'])") && ui.includes("optAcc(['expense'])"));
process.exit(failed ? 1 : 0);
