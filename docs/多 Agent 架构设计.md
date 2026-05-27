# 多 Agent 架构设计

## 需求描述

Yi-One 产品定位是日常工作中的通用 Agent 助手，由于日常工作的多样性和复杂性，我们很难通过一个单一的 Agent 定义来覆盖所有的工作场景；基于这个原因，我们需要为不同的工作场景配备不同的专家，并且为其配备相应的工具，能力和团队，以此来达到客户的业务目的；


## Agent 的管理

* Agent 通过中台服务定义；每一个 Agent 具有特定的系统提示词、工具集、技能集和子代理集合；
* Agent 的生命周期独立于客户端的生命周期之外；Agent 的新增、更新、删除不依赖于客户端更新；这使得Agent的生命周期管理具有极大的灵活性；
* Yi-One 客户端在程序启动时从中台获取最新的 Agent定义，并且基于缓存过期策略来保证客户端运行过程中始终保持相对较新的Agent定义，以此来达到良好的使用体验；当Agent的内容发生变化时，需要点击更新按钮，使变更同步到本地；

## Agent 相关概念及行为预期

### 系统提示词 （System Prompt）

系统提示词由中台创建Agent时定义，后续可修改；系统提示此描述了该Agent的概念定义，设计目标，能力范围，行为准则；系统提示词的长度应当限定在20000字以下；

### 工具集 （Tools）

工具是由 SDK 和客户端本身支持的功能合集，中台会记录客户端拥有的工具集合；创建Agent时，可以指定Agent可以调用的工具集合，后续可按需修改；随着客户端的升级更新，SDK和客户端支持的工具集会有所变动；客户端在加载工具集时，会取客户端已有工具集和中台定义的工具集的交集，以此保证Agent的稳定运行；

### 技能集 （Skills）

技能是对客户端能力的的扩展包，用户可以通过安装技能的方式来扩展Agent的能力边界；在Agent创建时，系统可以从中台中已有的技能列表中选择与Agent定义相符的技能添加进技能集中，后续可修改；原则上 Skills 数量应当<= 15 个，不做硬性规定；

### 子代理 （SubAgents）

当Agent的能力范围过大 / 需要面对的场景复杂时，单一一个Agent可能无法覆盖定义下的能力，此时，需要为该Agent配备一个细分领域的子代理，当进行相关任务时，Agent会拉起相应子代理执行特定任务，并在执行完成后将产物和结果交还给主代理；在中台中定义的任意一个代理，均可以设为其他代理的子代理；子代理也随代理创建后被指定；

## 多 Agent 管理时序

```mermaid
sequenceDiagram
    participant C as Yi-One Client
    participant Cache as Local Cache
    participant B as 中台服务
    participant Agent as Agent Runtime
    participant SubAgent as 子代理

    Note over C,B: 客户端启动 - 同步 Agent 定义
    C->>Cache: 读取缓存的 Agent 定义
    Cache-->>C: 返回缓存数据
    C->>B: 请求最新 Agent 定义
    B-->>C: 返回 Agent 列表（含版本号）
    C->>C: 比对版本号 / 缓存过期策略
    alt 缓存已过期或版本不一致
        C->>Cache: 更新本地 Agent 缓存
        C->>C: 重新加载 Agent（系统提示词 + 工具集 + 技能集）
    else 缓存有效
        C->>C: 使用本地缓存
    end

    Note over C,B: 用户手动同步
    C->>B: 点击「更新」按钮，强制拉取
    B-->>C: 返回最新 Agent 定义
    C->>Cache: 刷新本地缓存
    C->>C: 重新加载 Agent 配置

    Note over C,SubAgent: 多 Agent 协作 - 子代理委托
    User->>C: 提交复杂任务
    C->>Agent: 路由到对应主 Agent
    Agent->>Agent: 分析任务，识别需子代理处理的子任务
    Agent->>SubAgent: 创建 / 拉起子代理实例
    SubAgent->>SubAgent: 使用自有工具 + 技能执行子任务
    SubAgent-->>Agent: 返回执行结果和产物
    Agent->>Agent: 整合子代理结果
    Agent-->>C: 返回最终响应
    C-->>User: 展示结果

    Note over C,B: Agent 生命周期管理（中台侧）
    B->>B: 管理员新增 / 修改 / 删除 Agent
    C->>B: 下次启动或手动刷新时同步变更
```

## 执行结果

多 Agent 架构已完成开发并合入主分支，经测试验证运行正常。目前客户端已支持从中台动态获取 Agent 列表并按需缓存，用户可在管理页面查看、激活各 Agent 并配置其技能；会话中可自由切换 Agent，主 Agent 在下钻场景下可自动拉起子代理协同完成任务。整体功能符合设计预期，覆盖核心业务流程。

