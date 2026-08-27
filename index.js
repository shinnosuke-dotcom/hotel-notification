const axios = require("axios");
require("dotenv").config();

const {
  RAKUTEN_API_KEY,
  RAKUTEN_ACCESS_KEY,
  HOTEL_ID,
  RAKUTEN_AFFILIATE_ID,
  THREADS_ACCESS_TOKEN,
} = process.env;

const THREADS_API_BASE_URL = "https://graph.threads.net";

// 実行日の次の日を取得
const getNextDay = () => {
  const today = new Date();
  const nextDay = new Date(today);
  nextDay.setDate(today.getDate() + 1);
  return nextDay.toISOString().split("T")[0];
};

// 開始日から4ヶ月後の日付を取得
const getThreeMonthsLater = (startDate) => {
  const start = new Date(startDate);
  const threeMonthsLater = new Date(start);
  threeMonthsLater.setMonth(start.getMonth() + 4);
  return threeMonthsLater.toISOString().split("T")[0];
};

const START_DATE = getNextDay();
const END_DATE = getThreeMonthsLater(START_DATE);

const getDatesInRange = (startDate, endDate) => {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const dates = [];

  while (start <= end) {
    const checkin = new Date(start);
    const checkout = new Date(start);
    checkout.setDate(checkin.getDate() + 1);
    dates.push({
      checkinDate: checkin.toISOString().split("T")[0],
      checkoutDate: checkout.toISOString().split("T")[0],
    });
    start.setDate(start.getDate() + 1);
  }

  return dates;
};

const formatDate = (dateString) => {
  const date = new Date(dateString);
  const year = date.getFullYear();
  const month = ("0" + (date.getMonth() + 1)).slice(-2);
  const day = ("0" + date.getDate()).slice(-2);
  const weekDay = ["日", "月", "火", "水", "木", "金", "土"][date.getDay()];
  return `${year}/${month}/${day}(${weekDay})`;
};

const dates = getDatesInRange(START_DATE, END_DATE);
let hasError = false;
let latestError = null;

const checkAvailability = async () => {
  const nextDate = dates.shift();

  if (!nextDate) {
    if (hasError) {
      throw latestError;
    }
    return;
  }

  const { checkinDate, checkoutDate } = nextDate;

  try {
    const response = await axios.get(
      "https://openapi.rakuten.co.jp/engine/api/Travel/VacantHotelSearch/20170426",
      {
        headers: {
          Referer: "https://mura-shin.com/",
          Origin: "https://mura-shin.com/",
        },
        params: {
          applicationId: RAKUTEN_API_KEY,
          accessKey: RAKUTEN_ACCESS_KEY,
          affiliateId: RAKUTEN_AFFILIATE_ID,
          hotelNo: HOTEL_ID,
          checkinDate,
          checkoutDate,
          format: "json",
        },
      },
    );

    const data = response.data;

    if (data.hotels && data.hotels.length > 0) {
      // ホテル名
      // const hotelName = data.hotels[0].hotel[0].hotelBasicInfo.hotelName;
      // ホテルURL
      const hotelURL =
        data.hotels[0].hotel[0].hotelBasicInfo.hotelInformationUrl;

      const roomName =
        data.hotels[0].hotel[1].roomInfo[0].roomBasicInfo.roomName;
      const reserveUrl =
        data.hotels[0].hotel[1].roomInfo[0].roomBasicInfo.reserveUrl;

      const message = `【${formatDate(checkinDate)}】
ファンタジースプリングスホテルに空室あり🎌

部屋：${truncateString(roomName)}
予約：${reserveUrl}

#ディズニーシー #東京ディズニーシー #TDS #ファンタジースプリングスホテル #ディズニーホテル #ディズニー #pr`;

      await sendThreadsNotification(message, checkinDate);
    }
  } catch (error) {
    if (error?.response?.status !== 404) {
      console.error(
        `エラーが発生しました (チェックイン: ${checkinDate}):`,
        error?.response?.data || error.message || error,
      );
      hasError = true;
      latestError = error;
    }
  }

  if (dates.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return checkAvailability();
  }

  if (hasError) {
    throw latestError;
  }
};

// ============================================================
// Threads通知
//
// Threads APIは以下の流れで投稿する:
//
// 1. POST /me/threads
//    投稿コンテナを作成
//
// 2. GET /{container_id}
//    コンテナの状態を確認
//
// 3. POST /me/threads_publish
//    コンテナを公開
// ============================================================

const sendThreadsNotification = async (message, checkinDate) => {
  try {
    // ----------------------------------------------------------
    // アクセストークン確認
    // ----------------------------------------------------------

    if (!THREADS_ACCESS_TOKEN) {
      throw new Error("THREADS_ACCESS_TOKEN が設定されていません。");
    }

    // ----------------------------------------------------------
    // 文字数確認
    //
    // 文字の省略は一切しない。
    // 500文字を超えていたら投稿しない。
    // ----------------------------------------------------------

    if (message.length > 500) {
      throw new Error(
        `Threads投稿文字数が500文字を超えています: ${message.length}文字`,
      );
    }

    console.log(`Threads投稿文字数: ${message.length}/500`);

    // ==========================================================
    // 1. 投稿コンテナを作成
    // ==========================================================

    console.log("Threads投稿コンテナを作成しています...");

    const containerResponse = await axios.post(
      `${THREADS_API_BASE_URL}/me/threads`,
      null,
      {
        params: {
          media_type: "TEXT",
          text: message,
          access_token: THREADS_ACCESS_TOKEN,
        },
      },
    );

    const creationId = containerResponse.data?.id;

    if (!creationId) {
      throw new Error(
        `Threads投稿コンテナIDを取得できませんでした: ${JSON.stringify(
          containerResponse.data,
        )}`,
      );
    }

    console.log(`Threads投稿コンテナ作成成功: ${creationId}`);

    // ==========================================================
    // 2. 投稿コンテナの状態を確認
    //
    // 作成直後はまだ公開できない場合があるため、
    // STATUS が FINISHED になるまで待つ。
    // ==========================================================

    const maxAttempts = 10;
    const waitMilliseconds = 2000;

    let containerStatus = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      console.log(
        `Threads投稿コンテナの状態を確認しています... (${attempt}/${maxAttempts})`,
      );

      const statusResponse = await axios.get(
        `${THREADS_API_BASE_URL}/${creationId}`,
        {
          params: {
            fields: "id,status,error_message",
            access_token: THREADS_ACCESS_TOKEN,
          },
        },
      );

      containerStatus = statusResponse.data;

      console.log(
        "Threadsコンテナ状態:",
        JSON.stringify(containerStatus, null, 2),
      );

      // --------------------------------------------------------
      // FINISHED
      // --------------------------------------------------------

      if (containerStatus.status === "FINISHED") {
        console.log("Threads投稿コンテナの準備が完了しました。");

        break;
      }

      // --------------------------------------------------------
      // ERROR
      // --------------------------------------------------------

      if (containerStatus.status === "ERROR") {
        throw new Error(
          `Threads投稿コンテナの作成に失敗しました: ${
            containerStatus.error_message || JSON.stringify(containerStatus)
          }`,
        );
      }

      // --------------------------------------------------------
      // EXPIRED
      // --------------------------------------------------------

      if (containerStatus.status === "EXPIRED") {
        throw new Error(
          `Threads投稿コンテナが期限切れになりました: ${creationId}`,
        );
      }

      // --------------------------------------------------------
      // まだ処理中
      // --------------------------------------------------------

      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, waitMilliseconds));
      }
    }

    // ----------------------------------------------------------
    // 最終状態がFINISHEDでない場合
    // ----------------------------------------------------------

    if (containerStatus?.status !== "FINISHED") {
      throw new Error(
        `Threads投稿コンテナが公開可能な状態になりませんでした: ${JSON.stringify(
          containerStatus,
        )}`,
      );
    }

    // ==========================================================
    // 3. 投稿コンテナを公開
    // ==========================================================

    console.log("Threads投稿を公開しています...");

    const publishResponse = await axios.post(
      `${THREADS_API_BASE_URL}/me/threads_publish`,
      null,
      {
        params: {
          creation_id: creationId,
          access_token: THREADS_ACCESS_TOKEN,
        },
      },
    );

    const postId = publishResponse.data?.id;

    if (!postId) {
      throw new Error(
        `Threads投稿IDを取得できませんでした: ${JSON.stringify(
          publishResponse.data,
        )}`,
      );
    }

    console.log(`Threadsへの投稿が完了しました。Post ID: ${postId}`);

    return postId;
  } catch (error) {
    // ==========================================================
    // エラー表示
    // ==========================================================

    console.error("Threadsへの投稿中にエラーが発生しました:");

    if (error?.response?.data) {
      console.error(JSON.stringify(error.response.data, null, 2));
    } else {
      console.error(error?.message || error?.toString() || error);
    }

    if (checkinDate) {
      console.error(`チェックイン: ${checkinDate}`);
    }

    // ==========================================================
    // エラーを上位へ伝える
    // ==========================================================

    hasError = true;
    latestError = error;

    return null;
  }
};
function truncateString(str) {
  // 文字列が13文字以上の場合、12文字に切り取って"..."を追加
  if (str.length > 12) {
    return str.slice(0, 12) + "...";
  }
  return str;
}

// スクリプトの実行
checkAvailability().catch((error) => {
  console.error("全日程の確認完了後に例外を検知しました:", error);
  process.exitCode = 1;
});
