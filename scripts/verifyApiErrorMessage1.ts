import { check, summary } from './lib/testkit.js';
import { apiErrorMessage } from '../src/lib/apiErrorMessage.js';

const ARABIC = /[\u0600-\u06FF]/;

const internal = apiErrorMessage(500, { code: 'INTERNAL', error: 'Internal Server Error' }, { action: 'إنشاء الشركة', requestId: 'c25b4559-ff4b-43e8-9b0e-4904abbcdc35' });
check('AEM-1 a 500 INTERNAL becomes an Arabic message that says the action did NOT happen', ARABIC.test(internal) && internal.includes('لم يتم إنشاء الشركة') && !internal.includes('Internal Server Error'), internal);
check('AEM-2 the request id travels with the message', internal.includes('c25b4559-ff4b-43e8-9b0e-4904abbcdc35'), internal);
const arabic = apiErrorMessage(409, { message: 'رمز الشركة مستخدم بالفعل', code: 'CONFLICT' }, { action: 'إنشاء الشركة' });
check('AEM-3 the server Arabic reason is passed through unchanged', arabic === 'رمز الشركة مستخدم بالفعل', arabic);
const english = apiErrorMessage(400, { message: 'Company code is required', code: 'VALIDATION' }, { action: 'إنشاء الشركة' });
check('AEM-4 an English client message is never shown raw', ARABIC.test(english) && !english.includes('Company code is required'), english);
const forbidden = apiErrorMessage(403, { code: 'SEPARATION_OF_DUTIES' }, { action: 'اعتماد المستند' });
check('AEM-5 a forbidden refusal is Arabic and names the action', ARABIC.test(forbidden) && forbidden.includes('اعتماد المستند'), forbidden);
process.exit(summary().exitCode);
