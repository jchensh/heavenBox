#!/usr/bin/env bash
# 地面细节的“改前 / 改后”对照画面：固定的一套场景，原样重跑两次才比得了。
# 用法（在项目根目录，Git Bash）：
#   bash tools/ground-views.sh <preview_url> <输出目录> [只拍名字符合这个正则的，如 '^ring[01]']
#   例：bash tools/ground-views.sh http://localhost:63035/ .shots/ground-after/views   （地址每次起预览都会变，用 forgeax_run_current_game 给的那个）
#   改前的那一套在 .shots/ground-before/views（2026-12-28 拍的）。
# 做了什么：按下面的清单逐个调 tools/headless-shot.mjs（无界面 Chrome，一次一个，不开窗口），每个场景拍一张 2560×1440。
# 全部固定用地图种子 11（和 tools/readability/scenes.mjs 的 SEED 一样）；probe=1&dist=N 只是借量数的调试入口把镜头固定在 N 米。
# 这是重活：跑之前先抢全机的构建锁（见项目说明），跑完放掉。拍完每张都要打开看，确认是游戏画面。
# 全套 24 张要十一二分钟；要分几段拍（每段占锁短一点）就用第三个参数挑名字，场景和参数还是下面这一份，不要另抄。
set -u
URL="${1:?缺少 preview_url}"
OUT="${2:?缺少输出目录}"
ONLY="${3:-}"
cd "$(dirname "$0")/.."
SEED=11
FAILED=0
shot() { # shot <名字> <网址参数> [第几秒]
  if [ -n "$ONLY" ] && ! [[ "$1" =~ $ONLY ]]; then return 0; fi
  echo "== $1  ?$2"
  node tools/headless-shot.mjs "$OUT" --url "$URL" --query "$2&seed=$SEED" --label "$1" --times "${3:-10}" --width 2560 --height 1440 || FAILED=$((FAILED + 1))
}

# 一、四个环带 × 三种镜头：默认 36 米（平常玩的样子）、拉到最近 21 米（近看地面）、最远 48 米。展台 1～4 = 古林 / 原野 / 废堡 / 王座。
for i in 1 2 3 4; do
  shot "ring$((i - 1))-d36" "showcase=$i&probe=1&dist=36"
  shot "ring$((i - 1))-d21" "showcase=$i&probe=1&dist=21"
  shot "ring$((i - 1))-d48" "showcase=$i&probe=1&dist=48"
done

# 二、看风景：坡、河岸、湿地、碎石坡、浅滩、焦土、河谷（编号见 assets/shared/terrain-tour-message.ts 的 TOUR_NAMES）。
shot tour1-throne-hill "tour=1"
shot tour2-bridge-bank "tour=2"
shot tour4-edge-lowland "tour=4"
shot tour5-wetland "tour=5"
shot tour6-scree "tour=6"
shot tour7-shallows "tour=7"
shot tour8-scorched "tour=8"
shot tour11-valley "tour=11"

# 三、展台：树林里、废墟全景、原野的桦树和石冢、王座混战。
shot show9-grove "showcase=9"
shot show11-ruins "showcase=11"
shot show13-plains "showcase=13"
shot show4-throne "showcase=4"

echo "拍完，失败 $FAILED 个；输出在 $OUT"
exit $FAILED
