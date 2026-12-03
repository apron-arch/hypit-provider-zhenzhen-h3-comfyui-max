# provider-seedance-h3

可复用的 Hypit Runtime Endpoint Provider，把 Seedance API 的 **MiniMax H3 ComfyUI Max**（`minimax-h3-comfyui-max`）包装成标准 Hypit 视频生成能力。

支持文生视频、普通参考图图生视频和参考音频；不依赖本地桥接服务，提交任务后会直接轮询线上接口并回收视频。H3 没有首帧/尾帧约束，也没有生成音频开关，Provider 会拒绝无法保留语义的请求。

## 前提：Hypit CLI ≠ Hypit Skill

用户级 Hypit **Skill** 只提供制作规范与文档，不包含可执行命令。先确认 CLI 可用：

```bash
hypit --version
hypit paths
```

若提示 `command not found`，安装可执行包（二选一）：

```bash
npm install --global @hypit/hypit       # 全局命令
npm install --save-dev @hypit/hypit     # 项目内，用 npm exec --no -- hypit ... 调用
```

## 安装到你的 Hypit 工程

在**工程根目录**安装（不是装进 WorkBuddy）：

```bash
npm install /Users/apron/Documents/github/provider-seedance-h3
npm install @hypit/runtime-local
```

`@hypit/hypit`、`@hypit/runtime-local`、`@hypit/generation` 是 peerDependencies，由宿主 Hypit 环境提供，npm 7+ 会自动补齐缺失的 peer。当前要求 Node `>=22.15.0`；验证版本：`@hypit/hypit 0.3.6` / `@hypit/runtime-local 0.1.1` / `@hypit/generation 0.1.0`。

发布到 npm registry 后：`npm install provider-seedance-h3 @hypit/runtime-local`。

> 包必须真实出现在工程的 `node_modules` 中：Hypit 需要加载所有已声明的 Endpoint 包来发现能力，任何一个声明包未安装都会阻塞发现。

## 配置 Runtime Profile

把包内 `config/hypit.runtime.json` 复制为工程根目录的 `hypit.runtime.json`，或把其中的 `seedance.h3-comfyui-max` Endpoint 合并进现有 Profile：

```json
{
  "endpoints": {
    "seedance.h3-comfyui-max": {
      "use": "provider-seedance-h3",
      "config": {
        "baseUrl": "https://api.seedance.nz",
        "model": "minimax-h3-comfyui-max",
        "apiKey": { "store": "local", "key": "seedance.apiKey" },
        "concurrency": 1,
        "pollIntervalMs": 5000
      }
    }
  }
}
```

若使用独立 Profile：`hypit runtime use hypit.runtime.json`；新工程先 `hypit runtime init` 再合并 Endpoint。

**能力路由**：该 Profile 里只有这一个 Endpoint 实现 `@hypit/seedance@1#seedance-2-mini`，按 Hypit 规则「唯一合格 Endpoint 无需显式映射」，生成请求会自动路由过来。若以后再声明第二个实现同一能力的 Endpoint，才需要在 Profile 里补一条能力到 Endpoint 的映射，否则会报「多个未绑定选择」错误。

## 完整使用流程

```bash
cd /path/to/your-hypit-project

# 1. 安装模块
npm install /Users/apron/Documents/github/provider-seedance-h3

# 2. 选中 Profile
cp /Users/apron/Documents/github/provider-seedance-h3/config/hypit.runtime.json ./hypit.runtime.json
hypit runtime use hypit.runtime.json

# 3. 配置 API Key（不要写进 JSON）
printf 'sk-你的密钥' > /tmp/seedance.key
hypit auth login seedance.h3-comfyui-max --from /tmp/seedance.key
rm /tmp/seedance.key

# 4. 验证
hypit doctor --endpoint seedance.h3-comfyui-max
hypit auth status seedance.h3-comfyui-max
hypit plan runs/build.svrun

# 5. 照常构建
hypit build runs/build.svrun --follow
hypit get <build-id> --output final.video --to output/final.mp4
```

**不需要在 SVML 中指定 Endpoint**：工程中符合 H3 支持矩阵的 `seedance:TextVideo` / `seedance:ReferenceVideo` 请求会由该 Endpoint 执行，远端模型由 `config.model` 固定为 `minimax-h3-comfyui-max`。`FrameVideo`、参考视频、尾帧和 `generate-audio="true"` 会在规划或提交前被拒绝。

## 在 SVML 中使用

沿用 Hypit Seedance author surface，SVML 的 `model="mini"` 是固定能力槽位；真正远端模型由 Endpoint 的 `config.model` 决定。该能力由 Profile 中唯一的合格 Endpoint 自动接管，无需在 SVML 里指定 Endpoint。

```xml
<seedance:ReferenceVideo
  id="clip"
  model="mini"
  prompt="Keep the person and objects from <Picture 1>"
  duration="5"
  aspect-ratio="16:9"
>
  <seedance:Reference image={referenceFrame} person-reference="true"/>
</seedance:ReferenceVideo>
```

Provider 会完成：上传本地参考图 → 提交 `/v1/video/generations` → 轮询任务 → 下载结果 → 写入 Hypit resources。

## 参数与限制

| 输入 | 支持情况 |
| --- | --- |
| `prompt` | 支持 |
| `duration` | 3–15 秒，整数 |
| `resolution` | 480p/608p/720p/768p/896p/1088p/1280p/1440p；720p 映射为 768p |
| `aspectRatio` | 16:9、9:16 |
| `referenceImage` | 支持，上传后按序写入 `images`，最多 9 张 |
| `referenceAudio` | 支持，上传后写入 `metadata.audio_urls`，最多 3 段 |
| `firstFrame` / `referenceVideo` / `lastFrame` / `webSearch` | 不支持，会在规划或提交前拒绝 |
| `generateAudio` | H3 无对应开关；`true` 会拒绝，surface 默认的 `false` 不会传给 H3，也不保证输出静音 |
| `personReference` | Seedance surface 必需的分类字段；Provider 不会传给 H3，图片内容仍按普通参考图提交 |

参考素材按文件内容校验：图片仅 PNG/JPEG/WebP，每张 ≤20 MiB、合计 ≤80 MiB；音频仅 MP3/WAV，合计 ≤10 MiB。上传接口返回的参考地址必须是公网 HTTPS URL。

价格信息按文档声明为 $0.003/输出秒，参考上传免费；实际以服务商账单为准。提交请求超时或 5xx 时，任务可能已经被受理；Provider 会明确报告“结果未知”，不会自动重发，请先到 Seedance 核对任务。

## 编程式复用

纯请求翻译不依赖 Hypit：

```js
import { toSeedancePayload, parseTask } from "provider-seedance-h3/translate";

const payload = toSeedancePayload({
  prompt: "A teapot on a table",
  duration: 5,
  resolution: "720p",
  ratio: "16:9",
}, "minimax-h3-comfyui-max");
```

完整 Provider 工厂从包入口导出，但必须由 Hypit Runtime/loader 加载，不能直接在普通 Node 进程中导入：

```js
// 仅示意；实际由 Hypit 加载 Provider 包
import { createSeedanceH3Provider } from "provider-seedance-h3";
```

## 开发与打包

```bash
npm install
npm test
npm pack
```

`npm pack` 会先编译，产出 `provider-seedance-h3-0.2.1.tgz`，可直接交给其他 Hypit 项目安装。包内包含编译产物、类型声明、Runtime 配置模板和本说明。
