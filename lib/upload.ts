const formats = new Map([
  ["text/csv", "csv"], ["text/plain", "txt"], ["application/pdf", "pdf"],
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
]);

export function uploadFormat(file: Pick<File, "type" | "name">) {
  const suffix = file.name.toLowerCase().split(".").pop()?.replace(/^jpeg$/, "jpg");
  const format = formats.get(file.type);
  if (!file.type || file.type === "application/octet-stream") {
    return [...formats.values()].find(value => value === suffix);
  }
  if (suffix === "csv" && file.type === "text/plain") return "csv";
  if (file.name.includes(".") && suffix !== format) return undefined;
  return format;
}
