/**
 * meta-plugin-core：元弈插件中心共享规范包（P0 仓内包形态，仿 meta-payment-core）。
 *
 * 规范层共享、宿主层自留（§10.1）：包管 manifest 契约/校验、状态机四徽标派生、
 * 价格类型标识派生、旧 settings 双读映射；宿主管能力注册、执行环境、
 * 数据存储与权限上下文。纯 TS 零依赖，三项目同一份、各自锁版本接入。
 */
export * from './contract';
export * from './validate';
export * from './state';
export * from './legacy';
