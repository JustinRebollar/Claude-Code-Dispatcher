# Builds whisper.cpp's server with CUDA on Windows and downloads the model.
# Needs: git, CMake, Visual Studio 2022 Build Tools (C++), CUDA Toolkit 12.x.
$ErrorActionPreference = "Stop"

$Root  = Resolve-Path (Join-Path $PSScriptRoot "..")
$Tag   = if ($env:WHISPER_TAG) { $env:WHISPER_TAG } else { "v1.9.6" }
$Model = if ($env:WHISPER_MODEL_NAME) { $env:WHISPER_MODEL_NAME } else { "large-v3-turbo-q5_0" }
$Src   = Join-Path $Root "vendor\whisper.cpp"

if (-not (Test-Path (Join-Path $Src ".git"))) {
  git clone --depth 1 --branch $Tag https://github.com/ggml-org/whisper.cpp.git $Src
}

cmake -S $Src -B "$Src\build" -DGGML_CUDA=ON -DWHISPER_BUILD_EXAMPLES=ON -DWHISPER_BUILD_TESTS=OFF
cmake --build "$Src\build" --config Release -j --target whisper-server

New-Item -ItemType Directory -Force -Path (Join-Path $Root "models") | Out-Null
$Out = Join-Path $Root "models\ggml-$Model.bin"
if (-not (Test-Path $Out)) {
  Invoke-WebRequest -Uri "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$Model.bin" -OutFile "$Out.part"
  Move-Item "$Out.part" $Out
}

Write-Host "whisper-server: $Src\build\bin\Release\whisper-server.exe"
Write-Host "model:          $Out"
