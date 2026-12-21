import { createContext } from 'react';

// 全局应用上下文：工程、路由、保存能力。单独成模块，避免页面文件与入口文件互相 import。
export const AppCtx = createContext(null);
