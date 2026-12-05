复刻我提供的参考视频。

以下是项目创建说明

## 创建项目目录时，必须

创建正确的 package.json。

确保 package.json 中包含 "hypit": { "project": true }。

## 设置runtime profile

使用本地文件：/Users/apron/Documents/github/hypit-provider-zhenzhen-h3-comfyui-max/config/hypit.runtime.json

### 设置runtime profile命令

hypit runtime use /Users/apron/Documents/github/hypit-provider-zhenzhen-h3-comfyui-max/config/hypit.runtime.json

## 设置api key

使用本地文件：/Users/apron/Documents/github/hypit-provider-zhenzhen-h3-comfyui-max/seedance.key

### 设置api key命令  

hypit auth login seedance.h3-comfyui-max --from /Users/apron/Documents/github/hypit-provider-zhenzhen-h3-comfyui-max/seedance.key

## 验证密钥是否已经配置成功

hypit auth status seedance.h3-comfyui-max

## 检查 Provider

hypit doctor --endpoint seedance.h3-comfyui-max
