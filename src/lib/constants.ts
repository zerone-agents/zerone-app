/**
 * 对话消息分页大小。
 * 初始加载、加载更多、stream 完成同步等所有「显示用途」的消息获取统一使用此值，
 * 避免各处 magic number 不一致。前后端共用。
 *
 * 注意：发给 AI 模型的上下文构造（conversationHistory fallback）不使用此值，
 * 那是模型上下文长度，与显示分页是不同维度。
 */
export const MESSAGE_PAGE_SIZE = 20;
