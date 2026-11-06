/**
 * Real wire bytes from the recorded Russian-server probes (samp-web/docs/m6/185.71.66.21_7777.json = Absolute DM Play,
 * rp-crimegta.ru_7777.json = CrimeGTA Roleplay, 2026-10-18). The Cyrillic `*Text` values are what the probe recorded;
 * the hex is their CP1251 encoding made with Python `str.encode("cp1251")` (independent of cp1251.ts), and the dialog
 * title hex was cross-checked against the recorded latin1 mojibake in logTail ("{E1DFFF}Ðåãèñòðàöèÿ").
 * The join names are the logTail "player join" lines: the probe printed the raw wire bytes as latin1, so their hex is
 * exactly what the server sent.
 */
export const M6_DIALOG = {
  id: 2, style: 1,
  title: "7b4531444646467dd0e5e3e8f1f2f0e0f6e8ff",
  buttons: ["c4e0ebe5e5", "ceeff6e8e8"],
  body: "7b4646464646467dc4eee1f0ee20efeee6e0ebeee2e0f2fc20ede0207b3333434346467d4162736f6c75746520444d20506c61797b4646464646467d0accfb20f0e0e4e820e2e8e4e5f2fc20f2e5e1ff2c20f2fb20eaf0f3f2eee9210a0ad0e5eaeeece5ede4f3e5f2f1ff20f3f1f2e0edeee2e8f2fc20ede0f820eaebe8e5edf220f1207b3030464630307d73612d6d702e72757b4646464646467d0a0a7b4646464646467dc7e0efe8f8e820ede0f820495020e0e4f0e5f1207b3030464646467d3138352e37312e36362e32313a373737377b4646464646467d0a7b3333434346467d0acff0e8e4f3ece0e920efe0f0eeebfc7b4646464646467d0a70",
  titleText: "{E1DFFF}Регистрация",
  buttonText: ["Далее", "Опции"],
  bodyText: "{FFFFFF}Добро пожаловать на {33CCFF}Absolute DM Play{FFFFFF}\nМы ради видеть тебя, ты крутой!\n\nРекомендуется установить наш клиент с {00FF00}sa-mp.ru{FFFFFF}\n\n{FFFFFF}Запиши наш IP адрес {00FFFF}185.71.66.21:7777{FFFFFF}\n{33CCFF}\nПридумай пароль{FFFFFF}\np",
};
/** logTail 'player join' names: the probe printed the raw wire bytes as latin1 (mojibake) - these are the real bytes. */
export const M6_JOIN_NAMES_HEX: string[] = [
  "686f746b6e696665", // 'hotknife'
  "eceef2e2e5e9eae0", // 'ìîòâåéêà'
  "696e74656c6c656b74", // 'intellekt'
  "c4e6e5f45fcaeef1f2e0", // 'Äæåô_Êîñòà'
  "3930323336eff3e1e4fb", // '90236ïóáäû'
  "52e076e56e", // 'Ràvån'
  "caf0e5ecede8e95b5d", // 'Êðåìíèé[]'
];
export const M6_JOIN_NAMES_EXPECTED_AUTO: string[] = ["hotknife", "мотвейка", "intellekt", "Джеф_Коста", "90236пубды", "Ràvån", "Кремний[]"];
export const M6_PLAYER_NAMES_DECODED = ["Alyaskaa", "METAL", "Mura", "Bond", "Rose", "Bonduelle", "Van[BRUTAL]", "ПАПА_ГРИБ", "Kiss", "Riona", "A1eX", "Живчик"];
export const M6_PLAYER_NAMES_HEX: string[] = ["416c7961736b6161", "4d4554414c", "4d757261", "426f6e64", "526f7365", "426f6e6475656c6c65", "56616e5b42525554414c5d", "cfc0cfc05fc3d0c8c1", "4b697373", "52696f6e61", "41316558", "c6e8e2f7e8ea"];
export const M6_CRIMEGTA_CHAT_TEXT: string[] = ["Пожалуйста подождите...", "Форум нашей игры: crimegta.com", "Твой ник (webprobe276) недопустим для RP игры!", "*** Поменяй свой ник! Формат: Имя_Фамилия. Например: Ivan_Susanin, John_Carter."];
export const M6_CRIMEGTA_CHAT_HEX: string[] = ["cfeee6e0ebf3e9f1f2e020efeee4eee6e4e8f2e52e2e2e",
  "d4eef0f3ec20ede0f8e5e920e8e3f0fb3a206372696d656774612e636f6d",
  "d2e2eee920ede8ea202877656270726f62653237362920ede5e4eeeff3f1f2e8ec20e4ebff20525020e8e3f0fb21",
  "2a2a2a20cfeeece5edffe920f1e2eee920ede8ea2120d4eef0ece0f23a20c8ecff5fd4e0ece8ebe8ff2e20cde0eff0e8ece5f03a204976616e5f537573616e696e2c204a6f686e5f4361727465722e"];
export const M6_GAMETEXT = "~n~ ~n~ ~n~ ~n~ ~n~ ~n~ ~n~                                                               1";
