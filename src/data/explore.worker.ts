import { profileSource, type TypeChoices } from "./explore";


self.onmessage = (event: MessageEvent<{text:string; kind:string; overrides: TypeChoices}>) => {
  const { text, kind, overrides } = event.data;
  try { self.postMessage({ profile: profileSource(text,kind, overrides) }); }
  catch { self.postMessage({ error: "Could not profile this dataset." }); }
};
