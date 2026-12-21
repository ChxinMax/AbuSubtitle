// 对拍测试前端侧：输出 font-utils.js 的兜底映射，供 Python 与后端真源比对。
import { getFontMappings } from '../../frontend/src/font-utils.js';
process.stdout.write(JSON.stringify(getFontMappings()));
