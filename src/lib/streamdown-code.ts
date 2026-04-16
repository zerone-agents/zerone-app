import { code, createCodePlugin } from "@streamdown/code";

const _codePlugin = createCodePlugin();

function plainTokens(codeStr: string) {
  const trimmed = codeStr.endsWith("\n") ? codeStr.slice(0, -1) : codeStr;
  return trimmed.split("\n").map((line) => [
    { content: line, color: "inherit", bgColor: "transparent", htmlStyle: {}, offset: 0 },
  ]);
}

export const safeCode: typeof _codePlugin = {
  ..._codePlugin,
  highlight(params, callback) {
    const trimmedCode = params.code.endsWith("\n")
      ? params.code.slice(0, -1)
      : params.code;

    if (!_codePlugin.supportsLanguage(params.language)) {
      return { bg: "transparent", fg: "inherit", tokens: plainTokens(params.code) };
    }

    return _codePlugin.highlight({ ...params, code: trimmedCode }, callback);
  },
};

export { code };
