import {
  TALIBUS_ACTION_COUNT,
  TALIBUS_INPUT_SIZE
} from "./chunk-UOL5MLAX.js";

// server/createPokerServer.ts
import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { WebSocketServer, WebSocket } from "ws";

// src/app/services/potLayers.ts
function buildPotLayers(contributions) {
  const committed = contributions.filter((entry) => entry.committed > 0);
  const amounts = committed.map((entry) => entry.committed);
  const maxCommitment = Math.max(0, ...amounts);
  for (const { eligibleThrough } of contributions) {
    if (eligibleThrough !== void 0 && eligibleThrough > 0 && eligibleThrough < maxCommitment) {
      amounts.push(eligibleThrough);
    }
  }
  const levels = [...new Set(amounts)].sort((a, b) => a - b);
  const pots = [];
  let previousLevel = 0;
  for (const level of levels) {
    const participants = committed.filter((entry) => entry.committed >= level);
    const isUncalled = participants.length === 1;
    pots.push({
      amount: (level - previousLevel) * participants.length,
      ...isUncalled ? { isUncalled } : {},
      // A single contributor owns an uncalled return even after leaving or folding.
      eligiblePlayerIds: (isUncalled ? participants : contributions.filter(
        (entry) => entry.eligible && (entry.eligibleThrough ?? entry.committed) >= level
      )).map((entry) => entry.playerId)
    });
    previousLevel = level;
  }
  return pots;
}
function inheritMatchedPotEligibility(layers, livePlayerIds) {
  const live = new Set(livePlayerIds);
  let lastEligible = [...live];
  return layers.map((layer) => {
    if (layer.isUncalled) return layer;
    const eligible = layer.eligiblePlayerIds.filter((id) => live.has(id));
    if (eligible.length > 0) lastEligible = eligible;
    return { ...layer, eligiblePlayerIds: lastEligible };
  });
}

// src/app/services/GameStateManager.ts
var GameStateManager = class _GameStateManager {
  constructor(config) {
    this.state = "waiting";
    this.players = [];
    this.communityCards = [];
    this.deck = [];
    this.currentPlayerIndex = 0;
    this.pot = 0;
    this.currentBet = 0;
    this.lastRaiseSize = 0;
    this.minBet = 0;
    this.blinds = { small: 0, big: 0 };
    this.round = 0;
    this.handContributions = /* @__PURE__ */ new Map();
    this.handSeatIds = [];
    this.publicActions = [];
    // 回应义务由 hasActed/投入表达；加注权以每位玩家最近行动时的完整幅度单独判断。
    this.actionBaselines = /* @__PURE__ */ new Map();
    this.suits = ["hearts", "diamonds", "clubs", "spades"];
    this.ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
    this.config = {
      minBet: config?.minBet || 10,
      blinds: config?.blinds || { small: 5, big: 10 },
      maxPlayers: config?.maxPlayers || 6,
      startingChips: config?.startingChips ?? 1e3
    };
    this.reset();
  }
  /**
   * 重置游戏状态到初始状态
   */
  reset() {
    this.state = "waiting";
    this.players = [];
    this.communityCards = [];
    this.deck = [];
    this.currentPlayerIndex = 0;
    this.pot = 0;
    this.currentBet = 0;
    this.lastRaiseSize = this.config.blinds.big;
    this.minBet = this.config.minBet;
    this.blinds = this.config.blinds;
    this.round = 0;
    this.handContributions.clear();
    this.handSeatIds = [];
    this.publicActions = [];
    this.actionBaselines.clear();
  }
  /**
   * 从公开快照重建一张独立牌桌，供搜索等只读场景使用。
   * 快照不含真实牌堆与其他座位底牌，重建后的牌桌必须先调用
   * createSimulationCopy 注入假想世界，才能继续发牌或模拟动作。
   */
  static fromSnapshot(snapshot) {
    const manager = new _GameStateManager({
      minBet: Math.max(1, snapshot.blinds.big),
      blinds: { ...snapshot.blinds },
      maxPlayers: Math.max(2, snapshot.players.length),
      startingChips: snapshot.publicHand?.startingStack ?? Math.max(1, ...snapshot.players.map((player) => player.chips))
    });
    manager.state = snapshot.state;
    manager.players = snapshot.players.map((player) => ({
      ...player,
      cards: player.cards.map((card) => ({ ...card }))
    }));
    manager.communityCards = snapshot.communityCards.map((card) => ({ ...card }));
    manager.deck = [];
    _GameStateManager.copyRuntimeState(manager, {
      state: snapshot.state,
      currentPlayerIndex: snapshot.currentPlayerIndex,
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      minBet: Math.max(1, snapshot.blinds.big),
      blinds: snapshot.blinds,
      round: snapshot.round,
      handContributions: new Map(
        snapshot.publicHand?.seats.map((seat) => [seat.playerId, seat.totalContribution]) ?? []
      ),
      handSeatIds: snapshot.publicHand?.seats.map((seat) => seat.playerId) ?? [],
      publicActions: snapshot.publicHand?.actions.map((action) => ({ ...action })) ?? [],
      actionBaselines: snapshot.publicHand ? _GameStateManager.baselinesForStreet(snapshot.publicHand.actions, snapshot.state) : /* @__PURE__ */ new Map()
    });
    return manager;
  }
  runtimeState() {
    return {
      state: this.state,
      currentPlayerIndex: this.currentPlayerIndex,
      pot: this.pot,
      currentBet: this.currentBet,
      lastRaiseSize: this.lastRaiseSize,
      minBet: this.minBet,
      blinds: this.blinds,
      round: this.round,
      handContributions: this.handContributions,
      handSeatIds: this.handSeatIds,
      publicActions: this.publicActions,
      actionBaselines: this.actionBaselines
    };
  }
  static copyRuntimeState(target, source) {
    target.state = source.state;
    target.currentPlayerIndex = source.currentPlayerIndex;
    target.pot = source.pot;
    target.currentBet = source.currentBet;
    target.lastRaiseSize = source.lastRaiseSize;
    target.minBet = source.minBet;
    target.blinds = { ...source.blinds };
    target.round = source.round;
    target.handContributions = new Map(source.handContributions);
    target.handSeatIds = [...source.handSeatIds];
    target.publicActions = source.publicActions.map((action) => ({ ...action }));
    target.actionBaselines = new Map(
      [...source.actionBaselines].map(([playerId, baseline]) => [playerId, { ...baseline }])
    );
  }
  static baselinesForStreet(actions, stage) {
    const baselines = /* @__PURE__ */ new Map();
    for (const action of actions) {
      if (action.stage !== stage) continue;
      if (action.action === "raise") {
        baselines.set(action.playerId, {
          bet: action.totalTo,
          minRaiseSize: action.totalTo - action.previousBet
        });
      } else {
        baselines.set(action.playerId, {
          bet: Math.max(action.previousBet, action.totalTo),
          minRaiseSize: action.minRaiseSize
        });
      }
    }
    return baselines;
  }
  /**
   * 创建独立模拟牌桌：深拷贝全部私有状态，用 seed 覆盖在局玩家底牌，
   * 并把 deck 换成“下一次 pop 的顺序”。不会修改当前牌桌。
   */
  createSimulationCopy(seed) {
    const copy = new _GameStateManager({ ...this.config, blinds: { ...this.config.blinds } });
    copy.state = this.state;
    copy.players = this.players.map((player) => ({
      ...player,
      cards: (seed.holeCards.get(player.id) ?? []).map((card, index) => ({
        suit: card.suit,
        rank: card.rank,
        id: `sim-hole-${player.id}-${index}-${card.rank}-${card.suit}`
      }))
    }));
    copy.communityCards = this.communityCards.map((card) => ({ ...card }));
    copy.deck = [...seed.deck].reverse().map((card, index) => ({
      suit: card.suit,
      rank: card.rank,
      id: `sim-${index}-${card.rank}-${card.suit}`
    }));
    _GameStateManager.copyRuntimeState(copy, this.runtimeState());
    return copy;
  }
  /**
   * 设置庄家
   * @param playerId 玩家ID
   */
  setDealer(playerId) {
    for (const player2 of this.players) {
      player2.isDealer = false;
    }
    const player = this.players.find((p) => p.id === playerId);
    if (player) {
      player.isDealer = true;
    }
  }
  /**
   * 轮转庄家到下一位玩家
   *
   * `departedPlayerIds` 是已经解除入座、下一手要移除的座位；
   * `sittingOutPlayerIds` 是保座但本手不参与的座位（掉线未重连），只跳过、不移除。
   */
  rotateDealer(departedPlayerIds, sittingOutPlayerIds) {
    const currentDealerIndex = this.players.findIndex((p) => p.isDealer);
    for (let offset = 1; offset <= this.players.length; offset++) {
      const index = (currentDealerIndex + offset) % this.players.length;
      const candidate = this.players[index];
      if (candidate.chips > 0 && !departedPlayerIds?.has(candidate.id) && !sittingOutPlayerIds?.has(candidate.id)) {
        this.setDealer(candidate.id);
        return;
      }
    }
  }
  /**
   * 添加玩家
   * @param player 玩家信息
   * @returns 是否添加成功
   */
  addPlayer(player) {
    if (this.state !== "waiting") {
      return false;
    }
    if (this.players.length >= this.config.maxPlayers) {
      return false;
    }
    if (this.players.some((p) => p.id === player.id)) {
      return false;
    }
    const newPlayer = {
      ...player,
      cards: [],
      inGame: true,
      chipsInPot: 0,
      isActive: false,
      hasActed: false,
      isAI: player.isAI ?? false,
      chips: player.chips ?? this.config.startingChips
    };
    this.players.push(newPlayer);
    return true;
  }
  /**
   * 移除玩家
   * @param playerId 玩家ID
   * @returns 是否移除成功
   */
  removePlayer(playerId) {
    const initialLength = this.players.length;
    this.players = this.players.filter((player) => player.id !== playerId);
    return this.players.length < initialLength;
  }
  /**
   * 开始游戏
   *
   * `departedPlayerIds` 的座位会在本手开始前被移除；
   * `sittingOutPlayerIds` 的座位保留但本手不参加（掉线未重连），跳过发牌、盲注与庄家轮转。
   * @returns 是否开始成功
   */
  startGame(departedPlayerIds, sittingOutPlayerIds) {
    if (!this.getHandStartAvailability(departedPlayerIds, sittingOutPlayerIds).canStartHand) return false;
    this.rotateDealer(departedPlayerIds, sittingOutPlayerIds);
    if (departedPlayerIds?.size) {
      this.players = this.players.filter((player) => !departedPlayerIds.has(player.id));
    }
    this.state = "betting";
    this.round = 1;
    this.pot = 0;
    this.currentBet = this.blinds.big;
    this.lastRaiseSize = this.blinds.big;
    this.communityCards = [];
    this.deck = this.createShuffledDeck();
    this.handContributions.clear();
    this.handSeatIds = this.players.filter((player) => player.chips > 0 && !sittingOutPlayerIds?.has(player.id)).map((player) => player.id);
    this.publicActions = [];
    this.actionBaselines.clear();
    for (const player of this.players) {
      const isSittingOut = sittingOutPlayerIds?.has(player.id) === true;
      player.inGame = !isSittingOut && player.chips > 0;
      player.chipsInPot = 0;
      player.isActive = player.inGame;
      player.hasActed = false;
      player.cards = [];
      this.handContributions.set(player.id, 0);
    }
    this.dealHoleCards();
    if (this.players.filter((player) => player.inGame).length >= 2) {
      const dealerIndex = this.players.findIndex((p) => p.isDealer);
      const smallBlindIndex = this.getSmallBlindIndex(dealerIndex);
      const bigBlindIndex = this.getBigBlindIndex(dealerIndex);
      const smallBlindPlayer = this.players[smallBlindIndex];
      const smallBlindAmount = Math.min(this.blinds.small, smallBlindPlayer.chips);
      smallBlindPlayer.chips -= smallBlindAmount;
      smallBlindPlayer.chipsInPot += smallBlindAmount;
      this.pot += smallBlindAmount;
      this.addContribution(smallBlindPlayer.id, smallBlindAmount);
      const bigBlindPlayer = this.players[bigBlindIndex];
      const bigBlindAmount = Math.min(this.blinds.big, bigBlindPlayer.chips);
      bigBlindPlayer.chips -= bigBlindAmount;
      bigBlindPlayer.chipsInPot += bigBlindAmount;
      this.pot += bigBlindAmount;
      this.addContribution(bigBlindPlayer.id, bigBlindAmount);
      this.currentPlayerIndex = this.findNextActivePlayerIndex((bigBlindIndex + 1) % this.players.length);
    }
    return true;
  }
  getHandStartAvailability(departedPlayerIds, sittingOutPlayerIds) {
    let reason = null;
    if (this.state !== "waiting" && this.state !== "showdown") {
      reason = "\u5F53\u524D\u624B\u724C\u5C1A\u672A\u7ED3\u675F\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u7B97\u3002";
    } else if (this.pot > 0) {
      reason = "\u4E0A\u4E00\u624B\u5C1A\u672A\u5B8C\u6210\u7ED3\u7B97\u3002";
    } else if (this.players.filter(
      (player) => player.chips > 0 && !departedPlayerIds?.has(player.id) && !sittingOutPlayerIds?.has(player.id)
    ).length < 2) {
      reason = "\u81F3\u5C11\u4E24\u540D\u6709\u7B79\u7801\u73A9\u5BB6\u624D\u80FD\u7EE7\u7EED\u53D1\u724C\uFF1B\u96F6\u7B79\u7801\u73A9\u5BB6\u7559\u5EA7\u89C2\u770B\uFF0C\u4E0D\u81EA\u52A8\u8865\u7801\u3002";
    }
    return { canStartHand: reason === null, startHandBlockedReason: reason };
  }
  createShuffledDeck() {
    const deck2 = [];
    for (const suit of this.suits) {
      for (const rank of this.ranks) {
        deck2.push({
          suit,
          rank,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}-${rank}-${suit}`
        });
      }
    }
    for (let i = deck2.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck2[i], deck2[j]] = [deck2[j], deck2[i]];
    }
    return deck2;
  }
  dealHoleCards() {
    for (const player of this.players) {
      if (player.inGame && this.deck.length >= 2) {
        player.cards = [this.deck.pop(), this.deck.pop()];
      } else {
        player.cards = [];
      }
    }
  }
  dealCommunityCards(count) {
    if (count <= 0 || this.deck.length === 0) return;
    this.deck.pop();
    for (let i = 0; i < count; i++) {
      const card = this.deck.pop();
      if (!card) break;
      this.communityCards.push(card);
    }
  }
  getSmallBlindIndex(dealerIndex) {
    if (this.players.filter((player) => player.inGame).length === 2) {
      return dealerIndex;
    }
    return this.findNextInGamePlayerIndex(dealerIndex);
  }
  getBigBlindIndex(dealerIndex) {
    return this.findNextInGamePlayerIndex(this.getSmallBlindIndex(dealerIndex));
  }
  findNextInGamePlayerIndex(fromIndex) {
    for (let offset = 1; offset <= this.players.length; offset++) {
      const index = (fromIndex + offset) % this.players.length;
      if (this.players[index].inGame) return index;
    }
    return -1;
  }
  /**
   * 进入下一游戏阶段
   */
  nextState() {
    if (this.getActiveInGamePlayers().length <= 1 && this.state !== "waiting") {
      this.state = "showdown";
      return;
    }
    if (this.state === "betting") {
      this.state = "flop";
      this.round++;
      this.dealCommunityCards(3);
      this.resetBettingRound();
      return;
    }
    if (this.state === "flop") {
      this.state = "turn";
      this.round++;
      this.dealCommunityCards(1);
      this.resetBettingRound();
      return;
    }
    if (this.state === "turn") {
      this.state = "river";
      this.round++;
      this.dealCommunityCards(1);
      this.resetBettingRound();
      return;
    }
    if (this.state === "river") {
      this.state = "showdown";
      this.round++;
      return;
    }
    if (this.state === "showdown") {
      this.state = "waiting";
    }
  }
  /**
   * 重置下注轮次
   */
  resetBettingRound() {
    this.currentBet = 0;
    this.lastRaiseSize = this.blinds.big;
    this.actionBaselines.clear();
    for (const player of this.players) {
      player.chipsInPot = 0;
      player.hasActed = false;
    }
    const dealerIndex = this.players.findIndex((p) => p.isDealer);
    if (dealerIndex >= 0) {
      const firstToActIndex = (dealerIndex + 1) % this.players.length;
      this.currentPlayerIndex = this.findNextActivePlayerIndex(firstToActIndex);
    } else {
      this.currentPlayerIndex = this.findNextActivePlayerIndex(0);
    }
  }
  findNextActivePlayerIndex(startIndex) {
    if (this.players.length === 0) return 0;
    let attempts = 0;
    let index = (startIndex % this.players.length + this.players.length) % this.players.length;
    while (attempts < this.players.length) {
      const player = this.players[index];
      if (this.canPlayerActInCurrentRound(player)) {
        return index;
      }
      index = (index + 1) % this.players.length;
      attempts++;
    }
    return startIndex % this.players.length;
  }
  /**
   * 获取下一个玩家
   */
  nextPlayer() {
    let attempts = 0;
    const maxAttempts = this.players.length;
    do {
      this.currentPlayerIndex = (this.currentPlayerIndex + 1) % this.players.length;
      attempts++;
      if (attempts > maxAttempts) {
        break;
      }
    } while (!this.canPlayerActInCurrentRound(this.players[this.currentPlayerIndex]));
  }
  /**
   * 获取当前玩家
   */
  getCurrentPlayer() {
    return this.players[this.currentPlayerIndex];
  }
  /**
   * 下注操作 - 改进版，解决浮点数精度问题
   * @param playerId 玩家ID
   * @param amount 下注金额
   * @returns 操作结果
   */
  placeBet(playerId, amount, _reopenAction) {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, message: "Bet amount must be a positive finite number" };
    }
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === "waiting" || this.state === "showdown") {
      return { success: false, message: "Invalid player or player not in game" };
    }
    const previousBet = this.currentBet;
    const actualAmount = Math.min(amount, player.chips);
    if (actualAmount <= 0) {
      return { success: false, message: "Player has no chips to bet" };
    }
    if (player.chipsInPot + actualAmount > previousBet + 1e-3 && !this.hasRaiseRights(playerId)) {
      return { success: false, message: "Betting has not reopened for this player" };
    }
    if (player.chipsInPot + actualAmount > this.currentBet + 1e-3 && !this.hasOpponentAbleToRespond(playerId)) {
      return { success: false, message: "No opponent can respond to a raise" };
    }
    const publicAction = this.beforePublicAction(player);
    player.chips -= actualAmount;
    player.chipsInPot += actualAmount;
    this.pot += actualAmount;
    this.addContribution(player.id, actualAmount);
    const epsilon = 1e-3;
    if (Math.abs(player.chipsInPot - this.currentBet) > epsilon) {
      this.currentBet = Math.max(this.currentBet, player.chipsInPot);
    }
    const betIncreased = this.currentBet - previousBet > epsilon;
    if (betIncreased) {
      for (const other of this.players) {
        if (other.id !== playerId && other.inGame && other.isActive) {
          other.hasActed = false;
        }
      }
    }
    player.hasActed = true;
    this.recordActionBaseline(playerId);
    this.recordPublicAction(publicAction, player, betIncreased ? "raise" : "call", actualAmount);
    return {
      success: true,
      message: `Player ${playerId} bet ${actualAmount}`,
      newState: this.getSnapshot()
    };
  }
  /**
   * 弃牌操作
   * @param playerId 玩家ID
   * @returns 操作结果
   */
  fold(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === "waiting" || this.state === "showdown") {
      return { success: false, message: "Player not found" };
    }
    this.recordPublicAction(this.beforePublicAction(player), player, "fold", 0);
    player.inGame = false;
    player.isActive = false;
    player.hasActed = true;
    if (this.getActiveInGamePlayers().length <= 1) {
      this.state = "showdown";
    }
    return {
      success: true,
      message: `Player ${playerId} folded`,
      newState: this.getSnapshot()
    };
  }
  /**
   * 过牌操作
   * @param playerId 玩家ID
   * @returns 操作结果
   */
  check(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === "waiting" || this.state === "showdown") {
      return { success: false, message: "Player not found" };
    }
    if (player.chips <= 0) {
      return { success: false, message: "All-in player cannot check" };
    }
    const epsilon = 1e-3;
    if (player.chipsInPot + epsilon < this.getCurrentBet()) {
      return { success: false, message: "Cannot check when there is an outstanding bet" };
    }
    player.hasActed = true;
    this.recordActionBaseline(playerId);
    this.recordPublicAction(this.beforePublicAction(player), player, "check", 0);
    return {
      success: true,
      message: `Player ${playerId} checked`,
      newState: this.getSnapshot()
    };
  }
  /**
   * 跟注操作
   * @param playerId 玩家ID
   * @returns 操作结果
   */
  call(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === "waiting" || this.state === "showdown") {
      return { success: false, message: "Player not found" };
    }
    const amountToCall = this.getCurrentBet() - player.chipsInPot;
    if (amountToCall <= 0) {
      return this.check(playerId);
    }
    return this.placeBet(playerId, amountToCall);
  }
  /**
   * 加注操作
   * @param playerId 玩家ID
   * @param amount 加注金额（额外金额）
   * @returns 操作结果
   */
  raise(playerId, amount) {
    if (!Number.isFinite(amount) || amount <= 0) {
      return { success: false, message: "Raise amount must be a positive finite number" };
    }
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === "waiting" || this.state === "showdown") {
      return { success: false, message: "Player not found" };
    }
    if (!this.hasOpponentAbleToRespond(playerId)) {
      return { success: false, message: "No opponent can respond to a raise" };
    }
    const amountToCall = Math.max(0, this.currentBet - player.chipsInPot);
    if (player.chips <= amountToCall) {
      return { success: false, message: "Insufficient chips to raise" };
    }
    if (!this.hasRaiseRights(playerId)) {
      return { success: false, message: "Betting has not reopened for this player" };
    }
    const previousBet = this.currentBet;
    const minRaiseSize = previousBet === 0 ? this.blinds.big : this.lastRaiseSize;
    const minRaiseTotal = previousBet + minRaiseSize;
    const requestedTotal = previousBet + amount;
    const maxTotal = player.chipsInPot + player.chips;
    const actualTotal = Math.min(requestedTotal, maxTotal);
    const addAmount = Math.max(0, actualTotal - player.chipsInPot);
    const epsilon = 1e-3;
    const isAllIn = addAmount + epsilon >= player.chips;
    if (actualTotal + epsilon < minRaiseTotal) {
      if (isAllIn) {
        return this.placeBet(playerId, addAmount, false);
      }
      return {
        success: false,
        message: `Raise amount too small. Minimum raise size is ${minRaiseSize} (total to ${minRaiseTotal}).`
      };
    }
    const result = this.placeBet(playerId, addAmount, true);
    if (result.success && actualTotal - previousBet > epsilon) {
      this.lastRaiseSize = actualTotal - previousBet;
      this.recordActionBaseline(playerId);
    }
    return result;
  }
  /**
   * 判断下注轮次是否完成
   * @returns 是否完成
   */
  isBettingRoundComplete() {
    const activePlayers = this.players.filter((p) => p.inGame && p.isActive);
    if (activePlayers.length <= 1) {
      return true;
    }
    const playersAbleToAct = activePlayers.filter((player) => player.chips > 0);
    if (playersAbleToAct.length === 0) {
      return true;
    }
    if (playersAbleToAct.length === 1) {
      const remaining = playersAbleToAct[0];
      return remaining.chipsInPot + 1e-3 >= this.getCurrentBet();
    }
    const epsilon = 1e-3;
    return playersAbleToAct.every(
      (p) => p.hasActed && Math.abs(p.chipsInPot - this.currentBet) <= epsilon
    );
  }
  /**
   * 分配底池奖励
   * @param winnerId 获胜者ID，null表示平分
   */
  awardPot(winnerId) {
    if (winnerId !== null) {
      const winner = this.players.find((p) => p.id === winnerId);
      if (winner) {
        winner.chips += this.pot;
      }
    } else {
      const activePlayers = this.players.filter((p) => p.inGame);
      if (activePlayers.length > 0) {
        const splitAmount = Math.floor(this.pot / activePlayers.length);
        activePlayers.forEach((player) => {
          player.chips += splitAmount;
        });
      }
    }
    this.pot = 0;
  }
  /**
   * 按分配结果发放底池（支持主池/边池汇总后的分配）
   */
  settlePayouts(payouts) {
    let distributed = 0;
    for (const payout of payouts) {
      if (payout.amount <= 0) continue;
      const player = this.players.find((item) => item.id === payout.playerId);
      if (!player) continue;
      player.chips += payout.amount;
      distributed += payout.amount;
    }
    this.pot = Math.max(0, this.pot - distributed);
    if (this.pot < 1e-3) {
      this.pot = 0;
    }
  }
  /**
   * 获取游戏状态快照
   * @returns 状态快照
   */
  getSnapshot() {
    return {
      state: this.state,
      players: this.players.map((p) => ({ ...p })),
      communityCards: this.communityCards.map((c) => ({ ...c })),
      pot: this.pot,
      currentBet: this.getCurrentBet(),
      lastRaiseSize: this.lastRaiseSize,
      currentPlayerIndex: this.currentPlayerIndex,
      blinds: { ...this.blinds },
      round: this.round,
      ...this.handSeatIds.length > 0 ? {
        publicHand: {
          startingStack: this.config.startingChips,
          seats: this.handSeatIds.map((playerId) => ({
            playerId,
            totalContribution: this.handContributions.get(playerId) ?? 0
          })),
          actions: this.publicActions.map((action) => ({ ...action }))
        }
      } : {}
    };
  }
  beforePublicAction(player) {
    return {
      stage: this.state,
      playerId: player.id,
      previousBet: this.getCurrentBet(),
      previousContribution: player.chipsInPot,
      previousPot: this.pot,
      minRaiseSize: this.lastRaiseSize
    };
  }
  recordPublicAction(before, player, action, amount) {
    this.publicActions.push({ ...before, action, amount, totalTo: player.chipsInPot, allIn: player.chips === 0 });
  }
  /**
   * 获取有效动作列表
   * @param playerId 玩家ID
   * @returns 有效动作列表
   */
  getValidActions(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive || this.state === "waiting" || this.state === "showdown") return [];
    if (player.chips <= 0) return [];
    const actions = ["fold"];
    const amountToCall = Math.max(0, this.getCurrentBet() - player.chipsInPot);
    if (Math.abs(amountToCall) < 1e-3) {
      actions.push("check");
      if (player.chips > 0 && this.hasRaiseRights(playerId) && this.hasOpponentAbleToRespond(playerId)) {
        actions.push("raise");
      }
    } else {
      actions.push("call");
      if (player.chips > amountToCall && this.hasRaiseRights(playerId) && this.hasOpponentAbleToRespond(playerId)) {
        actions.push("raise");
      }
    }
    return actions;
  }
  // Getter方法
  getState() {
    return this.state;
  }
  getPlayers() {
    return [...this.players];
  }
  getActiveInGamePlayers() {
    return this.players.filter((player) => player.inGame && player.isActive);
  }
  getSingleRemainingPlayer() {
    const activePlayers = this.getActiveInGamePlayers();
    return activePlayers.length === 1 ? activePlayers[0] : null;
  }
  getPotBreakdown() {
    return buildPotLayers(this.players.map((player) => ({
      playerId: player.id,
      committed: this.handContributions.get(player.id) || 0,
      eligible: player.inGame
    })));
  }
  forceShowdown() {
    if (this.state !== "waiting") {
      this.state = "showdown";
    }
  }
  getPot() {
    return this.pot;
  }
  getCurrentBet() {
    const activePlayers = this.getActiveInGamePlayers();
    const fundedPlayers = activePlayers.filter((player) => player.chips > 0);
    if (activePlayers.length > 1 && fundedPlayers.length === 1) {
      return Math.max(0, ...activePlayers.filter((player) => player.id !== fundedPlayers[0].id).map((player) => player.chipsInPot));
    }
    return this.currentBet;
  }
  getCurrentPlayerIndex() {
    return this.currentPlayerIndex;
  }
  getCommunityCards() {
    return [...this.communityCards];
  }
  getBlinds() {
    return { ...this.blinds };
  }
  getRound() {
    return this.round;
  }
  canPlayerActInCurrentRound(player) {
    return player.inGame && player.isActive && player.chips > 0;
  }
  hasRaiseRights(playerId) {
    const baseline = this.actionBaselines.get(playerId);
    return !baseline || this.currentBet - baseline.bet + 1e-3 >= baseline.minRaiseSize;
  }
  recordActionBaseline(playerId) {
    this.actionBaselines.set(playerId, { bet: this.currentBet, minRaiseSize: this.lastRaiseSize });
  }
  hasOpponentAbleToRespond(playerId) {
    return this.players.some((player) => player.id !== playerId && this.canPlayerActInCurrentRound(player));
  }
  addContribution(playerId, amount) {
    if (amount <= 0) return;
    const current = this.handContributions.get(playerId) || 0;
    this.handContributions.set(playerId, current + amount);
  }
};

// src/app/ai/config/aiConfig.ts
var defaultConfig = {
  // 初级AI配置 - 自动call任何牌
  aggression: 0.3,
  bluffRate: 0.1,
  tightness: 0.2,
  minBet: 10,
  bigBlind: 20,
  smallBlind: 10,
  callThreshold: 0.1,
  // 很低的跟注阈值，几乎总是跟注
  raiseThreshold: 0.8,
  // 很高的加注阈值，很少加注
  foldThreshold: 0.05,
  // 很低的弃牌阈值，几乎从不弃牌
  monteCarloSamples: 1e3
};

// src/app/ai/config/aiProfiles.ts
var BOT_TIER_ORDER = ["low", "medium", "high", "xhigh", "max"];
var DEFAULT_BOT_TIER = "xhigh";
var LEGACY_BOT_TIER_ALIASES = {
  simple: "low",
  jax: "medium",
  talibus: "high",
  "talibus-plus": "xhigh"
};
var tierRank = (tier) => BOT_TIER_ORDER.indexOf(tier);
var isBotTier = (value) => typeof value === "string" && BOT_TIER_ORDER.includes(value);
var tierHasSearch = (tier) => tier === "xhigh" || tier === "max";
var tierUsesModel = (tier) => tierRank(tier) >= tierRank("high");
var getRuleProfileId = (tier) => tier === "low" ? "simple" : "jax";
var simpleConfig = {
  ...defaultConfig
};
var jaxConfig = {
  ...defaultConfig,
  aggression: 0.78,
  bluffRate: 0.08,
  tightness: 0.78,
  callThreshold: 0.28,
  raiseThreshold: 0.45,
  foldThreshold: 0.3,
  monteCarloSamples: 1500
};
var AI_PROFILES = {
  simple: {
    id: "simple",
    label: "\u7B80\u5355",
    config: simpleConfig,
    style: {
      aggression: 0.3,
      bluffRate: 0.1,
      semiBluffRate: 0.2,
      looseFactor: 0.1,
      betSizing: 0.6
    },
    rules: {
      usePreflopRangeFilter: false,
      useThreeBbResponse: false,
      useOutsGate: false,
      useMediumDrawMix: false,
      minPostflopRaisePotRatio: 0
    }
  },
  jax: {
    id: "jax",
    label: "Jax",
    config: jaxConfig,
    style: {
      aggression: 0.78,
      bluffRate: 0.08,
      semiBluffRate: 0.28,
      looseFactor: 0.08,
      betSizing: 0.6
    },
    rules: {
      usePreflopRangeFilter: true,
      useThreeBbResponse: true,
      useOutsGate: true,
      useMediumDrawMix: true,
      minPostflopRaisePotRatio: 0.5
    }
  }
};
var normalizeProfileId = (value) => value === "jax" ? "jax" : "simple";
var normalizeBotTier = (value) => {
  if (isBotTier(value)) return value;
  if (typeof value === "string" && Object.prototype.hasOwnProperty.call(LEGACY_BOT_TIER_ALIASES, value)) {
    return LEGACY_BOT_TIER_ALIASES[value];
  }
  return "low";
};
var normalizeBotTiers = (value, botCount, legacyMemorySeats) => Array.from({ length: Math.max(0, Math.floor(botCount)) }, (_, index) => {
  if (!Array.isArray(value) || !(index in value)) return DEFAULT_BOT_TIER;
  const raw = value[index];
  const tier = normalizeBotTier(raw);
  const legacyMemory = Array.isArray(legacyMemorySeats) && legacyMemorySeats[index] === true;
  return legacyMemory && raw === "talibus-plus" ? "max" : tier;
});
var getAIProfile = (profileId) => {
  const profile = AI_PROFILES[profileId];
  return {
    ...profile,
    config: { ...profile.config },
    style: { ...profile.style },
    rules: { ...profile.rules }
  };
};

// src/app/ai/evaluation/handEvaluator.ts
var HandEvaluator = class {
  // 评估手牌强度
  evaluateHand(holeCards, communityCards) {
    const allCards = [...holeCards, ...communityCards];
    const cardCount = allCards.length;
    if (cardCount === 7) {
      return this.evaluateCompleteHand(allCards);
    } else if (cardCount === 5) {
      return this.evaluateFlopHand(allCards);
    } else if (cardCount === 6) {
      return this.evaluateTurnHand(allCards);
    } else {
      return this.evaluatePreflopHand(holeCards);
    }
  }
  // 评估完整手牌（河牌阶段）
  evaluateCompleteHand(cards) {
    return {
      rank: 4,
      // STRAIGHT
      name: "Straight",
      description: "\u4E94\u5F20\u8FDE\u7EED\u7684\u724C",
      strength: 0.6
    };
  }
  // 评估翻牌阶段手牌
  evaluateFlopHand(cards) {
    return {
      rank: 2,
      // TWO_PAIR
      name: "Two Pair",
      description: "\u4E24\u5BF9",
      strength: 0.4
    };
  }
  // 评估转牌阶段手牌
  evaluateTurnHand(cards) {
    return {
      rank: 3,
      // THREE_OF_A_KIND
      name: "Three of a Kind",
      description: "\u4E09\u6761",
      strength: 0.5
    };
  }
  // 评估翻牌前手牌
  evaluatePreflopHand(holeCards) {
    if (holeCards.length !== 2) {
      return {
        rank: 0,
        // HIGH_CARD
        name: "High Card",
        description: "\u9AD8\u724C",
        strength: 0.2
      };
    }
    return {
      rank: 1,
      // ONE_PAIR
      name: "One Pair",
      description: "\u4E00\u5BF9",
      strength: 0.3
    };
  }
  // 比较两手牌的强度
  compareHands(hand1, hand2) {
    if (hand1.rank > hand2.rank) return 1;
    if (hand1.rank < hand2.rank) return -1;
    if (hand1.strength > hand2.strength) return 1;
    if (hand1.strength < hand2.strength) return -1;
    return 0;
  }
};
// 牌型等级定义 (从高到低)
HandEvaluator.HAND_RANKS = {
  ROYAL_FLUSH: 9,
  STRAIGHT_FLUSH: 8,
  FOUR_OF_A_KIND: 7,
  FULL_HOUSE: 6,
  FLUSH: 5,
  STRAIGHT: 4,
  THREE_OF_A_KIND: 3,
  TWO_PAIR: 2,
  ONE_PAIR: 1,
  HIGH_CARD: 0
};

// src/app/ai/evaluation/equityCalculator.ts
import pokersolver from "pokersolver";
var EquityCalculator = class {
  constructor(simulations = 600) {
    this.suits = ["hearts", "spades", "clubs", "diamonds"];
    this.ranks = [
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "J",
      "Q",
      "K",
      "A"
    ];
    this.handEvaluator = new HandEvaluator();
    this.simulations = simulations;
  }
  // =========================
  // 主接口
  // =========================
  /**
   * @param random 抽样随机流。缺省用 `Math.random`；AI 建议会传入自己的一条流，
   *               避免规则估值顺手消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  calculateEquity(holeCards, communityCards, opponents = 1, random = Math.random) {
    let wins = 0;
    let ties = 0;
    for (let i = 0; i < this.simulations; i++) {
      const knownCards = [...holeCards, ...communityCards];
      const deck2 = this.buildDeckExcluding(knownCards);
      const opponentHands = [];
      for (let o = 0; o < opponents; o++) {
        opponentHands.push(this.drawRandomCards(deck2, 2, random));
      }
      const remainingBoardCount = 5 - communityCards.length;
      const fullBoard = [
        ...communityCards,
        ...this.drawRandomCards(deck2, remainingBoardCount, random)
      ];
      const playerHand = this.solveWithPokerSolver(holeCards, fullBoard);
      let playerBeaten = false;
      let tie = false;
      for (const opp of opponentHands) {
        const oppHand = this.solveWithPokerSolver(opp, fullBoard);
        const winners = SolverHand.winners([playerHand, oppHand]);
        const playerWins = winners.includes(playerHand);
        const opponentWins = winners.includes(oppHand);
        if (!playerWins && opponentWins) {
          playerBeaten = true;
          break;
        }
        if (playerWins && opponentWins) {
          tie = true;
        }
      }
      if (!playerBeaten && !tie) {
        wins++;
      } else if (!playerBeaten && tie) {
        ties++;
      }
    }
    const winRate = wins / this.simulations;
    const tieRate = ties / this.simulations;
    const loseRate = 1 - winRate - tieRate;
    const equity = winRate + tieRate * 0.5;
    return {
      winRate,
      tieRate,
      loseRate,
      equity,
      simulations: this.simulations
    };
  }
  // =========================
  // 构建牌堆（移除已知牌）
  // =========================
  buildDeckExcluding(excluded) {
    const deck2 = [];
    for (const suit of this.suits) {
      for (const rank of this.ranks) {
        const card = { suit, rank };
        if (!this.containsCard(excluded, card)) {
          deck2.push(card);
        }
      }
    }
    return deck2;
  }
  // =========================
  // 抽随机牌（不会重复）
  // =========================
  drawRandomCards(deck2, count, random) {
    const drawn = [];
    for (let i = 0; i < count; i++) {
      const index = Math.floor(random() * deck2.length);
      drawn.push(deck2[index]);
      deck2.splice(index, 1);
    }
    return drawn;
  }
  // =========================
  // 工具函数
  // =========================
  containsCard(cards, target) {
    return cards.some(
      (c) => c.suit === target.suit && c.rank === target.rank
    );
  }
  solveWithPokerSolver(holeCards, communityCards) {
    const solverCards2 = [...holeCards, ...communityCards].map((card) => {
      const suit = card.suit.charAt(0);
      const rank = card.rank === "10" ? "T" : card.rank;
      return `${rank}${suit}`;
    });
    return SolverHand.solve(solverCards2);
  }
  // 可选保留：标准 pot odds
  calculatePotOdds(pot, callAmount) {
    if (callAmount === 0) return 0;
    return callAmount / (pot + callAmount);
  }
};
var { Hand: SolverHand } = pokersolver;

// src/app/ai/strategy/abstractions.ts
function buildAbstractState(player, gameState, callAmount, equityCalculator, estimate, random = Math.random) {
  const equity = estimate?.equity ?? equityCalculator.calculateEquity(
    player.cards,
    gameState.communityCards,
    gameState.activePlayers - 1,
    random
  ).equity;
  const potOdds = estimate?.potOdds ?? (callAmount === 0 ? 0 : callAmount / (gameState.pot + callAmount));
  const spr = gameState.pot > 0 ? player.chips / gameState.pot : 0;
  const { texture, hasFlushDraw, hasStraightDraw } = analyzeBoard(gameState.communityCards);
  return {
    equity,
    potOdds,
    spr,
    stage: gameState.gameStage === "showdown" || gameState.gameStage === "idle" ? "river" : gameState.gameStage,
    position: player.position === "BTN" ? "IP" : "OOP",
    boardTexture: texture,
    hasFlushDraw,
    hasStraightDraw
  };
}
function analyzeBoard(cards) {
  if (cards.length < 3) {
    return {
      texture: "dry",
      hasFlushDraw: false,
      hasStraightDraw: false
    };
  }
  const suitsCount = {};
  const ranks2 = cards.map((c) => rankToNumber(c.rank)).sort((a, b) => a - b);
  for (const c of cards) {
    suitsCount[c.suit] = (suitsCount[c.suit] || 0) + 1;
  }
  const maxSuit = Math.max(...Object.values(suitsCount));
  const hasFlushDraw = maxSuit >= 3;
  const hasStraightDraw = detectStraightPotential(ranks2);
  let texture = "dry";
  if (hasFlushDraw && hasStraightDraw) {
    texture = "wet";
  } else if (hasFlushDraw || hasStraightDraw) {
    texture = "semiWet";
  }
  return {
    texture,
    hasFlushDraw,
    hasStraightDraw
  };
}
function rankToNumber(rank) {
  const map = {
    "2": 2,
    "3": 3,
    "4": 4,
    "5": 5,
    "6": 6,
    "7": 7,
    "8": 8,
    "9": 9,
    "10": 10,
    "J": 11,
    "Q": 12,
    "K": 13,
    "A": 14
  };
  return map[rank];
}
function detectStraightPotential(ranks2) {
  if (ranks2.length < 3) return false;
  for (let i = 0; i < ranks2.length - 2; i++) {
    if (ranks2[i + 1] - ranks2[i] <= 2 && ranks2[i + 2] - ranks2[i + 1] <= 2) {
      return true;
    }
  }
  return false;
}

// src/app/ai/strategy/buckets.ts
function getHandCategory(equity, hasDraw) {
  if (equity > 0.85) return "nuts";
  if (equity > 0.7) return "strongMade";
  if (equity > 0.5) return "mediumMade";
  if (hasDraw && equity > 0.25) return "draw";
  if (equity > 0.25) return "weak";
  return "air";
}

// src/app/ai/strategy/outsAnalyzer.ts
var KNOWN_OUTS_BUCKETS = /* @__PURE__ */ new Set([4, 6, 8, 9, 11, 12, 15]);
var OutsAnalyzer = class {
  analyze(input) {
    const potOdds = clamp(input.potOdds, 0, 1);
    const equity = clamp(input.equity, 0, 1);
    if (input.stage !== "flop" && input.stage !== "turn") {
      const fallbackRate = equity;
      return {
        outs: 0,
        hitRate: fallbackRate,
        correctedHitRate: fallbackRate,
        potOdds,
        meetsThreshold: fallbackRate > potOdds,
        isComplex: false
      };
    }
    const cards = [...input.holeCards, ...input.communityCards];
    if (cards.length < 5) {
      return {
        outs: 0,
        hitRate: 0,
        correctedHitRate: 0,
        potOdds,
        meetsThreshold: false,
        isComplex: false
      };
    }
    const drawFeatures = this.detectDrawFeatures(input.holeCards, input.communityCards);
    const outs = this.estimateOuts(drawFeatures);
    const unseenCards = Math.max(1, 52 - input.holeCards.length - input.communityCards.length);
    const hitRate = this.calculateHitRate(outs, unseenCards, input.stage);
    const isComplex = this.isComplexBoard(drawFeatures, input.activePlayers, outs);
    const correctedHitRate = isComplex ? clamp(hitRate + clamp(equity - hitRate, -0.12, 0.12), 0, 1) : hitRate;
    return {
      outs,
      hitRate,
      correctedHitRate,
      potOdds,
      meetsThreshold: correctedHitRate > potOdds,
      isComplex
    };
  }
  detectDrawFeatures(holeCards, communityCards) {
    const allCards = [...holeCards, ...communityCards];
    const suitCounts = countValues(allCards.map((card) => card.suit));
    const rankCounts = countValues(allCards.map((card) => rankToNumber2(card.rank)));
    const boardRankCounts = countValues(communityCards.map((card) => rankToNumber2(card.rank)));
    const boardRanks = communityCards.map((card) => rankToNumber2(card.rank));
    const holeRanks = holeCards.map((card) => rankToNumber2(card.rank));
    const rankSet = buildRankSet(allCards);
    const maxSuitCount = Math.max(0, ...Object.values(suitCounts));
    const hasFlushDraw = maxSuitCount === 4;
    const { hasOpenEnded, hasGutshot, hasMadeStraight } = detectStraightFeatures(rankSet);
    const boardMaxRank = boardRanks.length > 0 ? Math.max(...boardRanks) : 0;
    const hasTwoOvercards = holeRanks.length === 2 && holeRanks[0] !== holeRanks[1] && holeRanks.every((rank) => rank > boardMaxRank) && holeRanks.every((rank) => !boardRanks.includes(rank));
    const holeImprovesPair = holeRanks.some((rank) => (rankCounts[rank] || 0) >= 2);
    const pairCount = Object.values(rankCounts).filter((count) => count >= 2).length;
    const hasTripsOrBetter = Object.values(rankCounts).some((count) => count >= 3);
    const hasTwoPairOrTrips = pairCount >= 2 || hasTripsOrBetter;
    const boardPairedOrTrips = Object.values(boardRankCounts).some((count) => count >= 2);
    const drawKinds = [hasFlushDraw, hasOpenEnded, hasGutshot, hasTwoOvercards].filter(Boolean).length;
    return {
      hasFlushDraw,
      hasOpenEnded: hasMadeStraight ? false : hasOpenEnded,
      hasGutshot: hasMadeStraight ? false : hasGutshot,
      hasTwoOvercards,
      holeImprovesPair,
      hasTwoPairOrTrips,
      boardPairedOrTrips,
      drawKinds
    };
  }
  estimateOuts(features) {
    if (features.hasFlushDraw && features.hasOpenEnded) {
      return 15;
    }
    if (features.hasFlushDraw && features.hasGutshot) {
      return 12;
    }
    if (features.hasFlushDraw && features.holeImprovesPair) {
      return 11;
    }
    if (features.hasFlushDraw) {
      return 9;
    }
    if (features.hasOpenEnded) {
      return 8;
    }
    if (features.hasTwoOvercards) {
      return 6;
    }
    if (features.hasGutshot || features.hasTwoPairOrTrips) {
      return 4;
    }
    return 0;
  }
  isComplexBoard(features, activePlayers, outs) {
    if (activePlayers >= 3) {
      return true;
    }
    if (features.boardPairedOrTrips) {
      return true;
    }
    if (features.drawKinds >= 2 && !KNOWN_OUTS_BUCKETS.has(outs)) {
      return true;
    }
    return false;
  }
  calculateHitRate(outs, unseen, stage) {
    const safeOuts = Math.max(0, Math.min(outs, unseen));
    if (safeOuts <= 0) {
      return 0;
    }
    if (stage === "turn") {
      return clamp(safeOuts / unseen, 0, 1);
    }
    if (unseen <= 1) {
      return clamp(safeOuts / unseen, 0, 1);
    }
    const missAll = combination(unseen - safeOuts, 2) / combination(unseen, 2);
    return clamp(1 - missAll, 0, 1);
  }
};
var countValues = (values) => {
  const result = {};
  for (const value of values) {
    result[value] = (result[value] || 0) + 1;
  }
  return result;
};
var rankToNumber2 = (rank) => {
  const mapping = {
    "2": 2,
    "3": 3,
    "4": 4,
    "5": 5,
    "6": 6,
    "7": 7,
    "8": 8,
    "9": 9,
    "10": 10,
    J: 11,
    Q: 12,
    K: 13,
    A: 14
  };
  return mapping[rank] || 0;
};
var buildRankSet = (cards) => {
  const set = /* @__PURE__ */ new Set();
  for (const card of cards) {
    const rank = rankToNumber2(card.rank);
    if (rank <= 0) {
      continue;
    }
    set.add(rank);
    if (rank === 14) {
      set.add(1);
    }
  }
  return set;
};
var detectStraightFeatures = (rankSet) => {
  let hasOpenEnded = false;
  let hasGutshot = false;
  let hasMadeStraight = false;
  for (let start = 1; start <= 10; start += 1) {
    const sequence = [start, start + 1, start + 2, start + 3, start + 4];
    const hits = sequence.filter((rank) => rankSet.has(rank)).length;
    if (hits === 5) {
      hasMadeStraight = true;
      continue;
    }
    if (hits !== 4) {
      continue;
    }
    const missing = sequence.find((rank) => !rankSet.has(rank));
    if (missing === void 0) {
      continue;
    }
    if (missing === start || missing === start + 4) {
      hasOpenEnded = true;
    } else {
      hasGutshot = true;
    }
  }
  return { hasOpenEnded, hasGutshot, hasMadeStraight };
};
var combination = (n, k) => {
  if (k < 0 || n < k) {
    return 0;
  }
  if (k === 0 || n === k) {
    return 1;
  }
  if (k === 1) {
    return n;
  }
  return n * (n - 1) / 2;
};
var clamp = (value, min, max) => {
  if (!Number.isFinite(value)) {
    return min;
  }
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
};

// src/app/ai/engine/strategyEngine.ts
var StrategyEngine = class {
  constructor(style, profile = getAIProfile("simple")) {
    this.equityCalculator = new EquityCalculator(600);
    this.style = style;
    this.profile = profile;
    this.outsAnalyzer = new OutsAnalyzer();
  }
  setProfile(profile) {
    this.profile = profile;
    this.style = profile.style;
  }
  generateDecision(player, gameState, equityEstimate, random = Math.random) {
    const callAmount = equityEstimate?.callAmount ?? Math.max(0, gameState.currentBet - player.chipsInPot);
    const bigBlind = Math.max(1, gameState.minBet);
    const validActions = equityEstimate?.validActions ?? this.getValidActions(player, gameState);
    const abstractState = buildAbstractState(
      player,
      gameState,
      callAmount,
      this.equityCalculator,
      equityEstimate,
      random
    );
    const handCategory = getHandCategory(
      abstractState.equity,
      abstractState.hasFlushDraw || abstractState.hasStraightDraw
    );
    const distribution = this.computeStrategyDistribution(
      player,
      gameState,
      abstractState,
      validActions,
      handCategory,
      callAmount,
      bigBlind
    );
    return {
      distribution,
      handCategory,
      boardTexture: abstractState.boardTexture,
      validActions,
      callAmount,
      abstractState
    };
  }
  getValidActions(player, gameState) {
    const actions = [];
    const callAmount = Math.max(0, gameState.currentBet - player.chipsInPot);
    if (player.chips <= 0) {
      return actions;
    }
    if (callAmount === 0) {
      actions.push("check");
      actions.push("raise");
    } else {
      actions.push("fold");
      actions.push("call");
      if (player.chips > callAmount) {
        actions.push("raise");
      }
    }
    return actions;
  }
  computeStrategyDistribution(player, gameState, state, validActions, category, callAmount, bigBlind) {
    let dist = this.buildBaseDistribution(state, category, callAmount);
    if (this.profile.rules.usePreflopRangeFilter) {
      dist = this.applyPreflopRangeFilter(player, gameState, state, dist, callAmount);
    } else if (callAmount > 0 && state.stage === "preflop" && bigBlind > 0) {
      dist = this.applyGenericThreeBbShift(state, category, dist, callAmount, bigBlind);
    }
    if (this.profile.rules.useThreeBbResponse) {
      dist = this.applyThreeBbResponse(player, gameState, state, dist, callAmount, bigBlind);
    }
    if (this.profile.rules.useMediumDrawMix) {
      dist = this.applyMediumDrawMix(state, category, dist, callAmount);
    }
    if (this.profile.rules.useOutsGate) {
      dist = this.applyOutsGate(player, gameState, state, category, dist, callAmount);
    }
    if (callAmount === 0) {
      const checkProbability = (dist["call"] || 0) + (dist["fold"] || 0);
      if (checkProbability > 0) {
        dist["check"] = (dist["check"] || 0) + checkProbability;
      }
      delete dist["call"];
      delete dist["fold"];
    }
    return this.normalize(dist, validActions);
  }
  buildBaseDistribution(state, category, callAmount) {
    const { equity, potOdds } = state;
    const dist = {};
    const isPlusEV = equity > potOdds;
    if (!isPlusEV) {
      const foldCap = 0.75;
      const fold = Math.min(1 - this.style.looseFactor, foldCap);
      const call = 1 - fold;
      dist["fold"] = fold;
      dist["call"] = call;
      if (category === "draw") {
        const raise = Math.min(0.12, this.style.semiBluffRate);
        dist["raise"] = raise;
        dist["call"] = Math.max(0, call - raise);
      }
      if (category === "air") {
        const raise = Math.min(0.1, Math.max(0.05, this.style.bluffRate));
        dist["raise"] = raise;
        dist["call"] = Math.max(0, (dist["call"] || 0) - raise);
      }
      return dist;
    }
    switch (category) {
      case "nuts":
        dist["raise"] = 0.95;
        dist["call"] = 0.05;
        break;
      case "strongMade":
        dist["raise"] = Math.max(0.55, this.style.aggression);
        dist["call"] = 1 - dist["raise"];
        break;
      case "mediumMade":
        dist["call"] = 0.55;
        dist["raise"] = Math.min(0.35, this.style.semiBluffRate + 0.1);
        dist["fold"] = Math.max(0, 1 - dist["call"] - dist["raise"]);
        break;
      case "draw":
        dist["raise"] = Math.min(0.4, this.style.semiBluffRate + 0.15);
        dist["call"] = 0.45;
        dist["fold"] = Math.max(0, 1 - dist["raise"] - dist["call"]);
        break;
      case "weak":
        dist["call"] = Math.max(this.style.looseFactor, 0.2);
        dist["fold"] = 1 - dist["call"];
        break;
      case "air":
        dist["raise"] = Math.min(0.35, Math.max(this.style.bluffRate, 0.15));
        dist["fold"] = 1 - dist["raise"];
        break;
      default:
        if (callAmount === 0) {
          dist["check"] = 1;
        } else {
          dist["fold"] = 1;
        }
        break;
    }
    return dist;
  }
  applyGenericThreeBbShift(state, category, dist, callAmount, bigBlind) {
    const openSize = callAmount / bigBlind;
    if (openSize > 3.5) {
      return dist;
    }
    const fold = dist["fold"] || 0;
    if (fold <= 0) {
      return dist;
    }
    const next = { ...dist };
    const shift = Math.min(0.2, fold * 0.6);
    if (category === "nuts" || category === "strongMade") {
      next["raise"] = (next["raise"] || 0) + shift * 0.5;
      next["call"] = (next["call"] || 0) + shift * 0.5;
    } else if (category === "mediumMade" || category === "draw") {
      next["call"] = (next["call"] || 0) + shift * 0.8;
      next["raise"] = (next["raise"] || 0) + shift * 0.2;
    } else if (category === "weak") {
      next["call"] = (next["call"] || 0) + shift;
    } else {
      next["call"] = (next["call"] || 0) + shift * 0.4;
      next["raise"] = (next["raise"] || 0) + shift * 0.1;
    }
    next["fold"] = Math.max(0, fold - shift);
    return next;
  }
  applyPreflopRangeFilter(player, gameState, state, dist, callAmount) {
    if (state.stage !== "preflop" || player.cards.length < 2) {
      return dist;
    }
    const handGroup = this.classifyPreflopGroup(player.cards);
    const position = this.classifyTablePosition(player, gameState);
    const isLate = position === "late";
    if (handGroup === "trash") {
      return callAmount > 0 ? { fold: 1 } : { check: 1 };
    }
    if (handGroup === "speculative" && !isLate && callAmount > 0) {
      return { fold: 1 };
    }
    if (callAmount === 0) {
      if (handGroup === "speculative") {
        return isLate ? { raise: 0.7, check: 0.3 } : { check: 1 };
      }
      if (handGroup === "medium") {
        return { raise: 0.85, check: 0.15 };
      }
      return { raise: 0.95, check: 0.05 };
    }
    if (handGroup === "medium") {
      return {
        fold: Math.min(0.25, dist["fold"] || 0.1),
        call: Math.max(0.65, dist["call"] || 0.65),
        raise: Math.min(0.15, dist["raise"] || 0.15)
      };
    }
    if (handGroup === "speculative") {
      if (isLate && state.spr >= 8) {
        return { call: 0.85, fold: 0.15 };
      }
      return { fold: 1 };
    }
    return dist;
  }
  applyThreeBbResponse(player, gameState, state, dist, callAmount, bigBlind) {
    if (state.stage !== "preflop" || callAmount <= 0 || bigBlind <= 0 || player.cards.length < 2) {
      return dist;
    }
    const openSize = callAmount / bigBlind;
    if (openSize < 2.5 || openSize > 3.5) {
      return dist;
    }
    const handGroup = this.classifyPreflopGroup(player.cards);
    const position = this.classifyTablePosition(player, gameState);
    const isLate = position === "late";
    if (handGroup === "medium") {
      return { call: 0.75, raise: 0.15, fold: 0.1 };
    }
    if (handGroup === "premium") {
      return { raise: 0.65, call: 0.35 };
    }
    if (handGroup === "speculative") {
      if (isLate && state.spr >= 8) {
        return { call: 0.8, fold: 0.2 };
      }
      return { fold: 1 };
    }
    return { fold: 1 };
  }
  applyOutsGate(player, gameState, state, category, dist, callAmount) {
    if (callAmount <= 0) {
      return dist;
    }
    if (state.stage !== "flop" && state.stage !== "turn") {
      return dist;
    }
    if (category !== "mediumMade" && category !== "draw") {
      return dist;
    }
    const outs = this.outsAnalyzer.analyze({
      holeCards: player.cards,
      communityCards: gameState.communityCards,
      stage: state.stage,
      activePlayers: gameState.activePlayers,
      potOdds: state.potOdds,
      equity: state.equity
    });
    if (outs.meetsThreshold) {
      return dist;
    }
    const next = { ...dist };
    next["fold"] = Math.max(0.75, next["fold"] || 0);
    const remain = Math.max(0, 1 - next["fold"]);
    const continueWeight = (next["call"] || 0) + (next["raise"] || 0);
    if (continueWeight > 0) {
      const scale = remain / continueWeight;
      next["call"] = (next["call"] || 0) * scale;
      next["raise"] = (next["raise"] || 0) * scale;
    } else {
      next["call"] = remain;
    }
    return next;
  }
  applyMediumDrawMix(state, category, dist, callAmount) {
    if (state.stage === "preflop") {
      return dist;
    }
    if (category !== "mediumMade" && category !== "draw") {
      return dist;
    }
    if (callAmount === 0) {
      return { check: 0.5, raise: 0.5 };
    }
    return { call: 0.5, raise: 0.5, fold: 0 };
  }
  classifyPreflopGroup(cards) {
    if (cards.length < 2) {
      return "trash";
    }
    const first = rankToValue(cards[0].rank);
    const second = rankToValue(cards[1].rank);
    const high = Math.max(first, second);
    const low = Math.min(first, second);
    const suited = cards[0].suit === cards[1].suit;
    const isPair = first === second;
    if (isPair) {
      if (high >= 12) return "premium";
      if (high >= 7) return "medium";
      return "speculative";
    }
    if (high === 14 && low === 13) {
      return "premium";
    }
    if (high === 14 && low === 12) {
      return "medium";
    }
    if (high === 14 && low === 11 && suited) {
      return "medium";
    }
    if (high === 14 && suited && low >= 2 && low <= 10) {
      return "speculative";
    }
    if (suited && Math.abs(high - low) === 1) {
      return "speculative";
    }
    return "trash";
  }
  classifyTablePosition(player, gameState) {
    const label = player.position.toUpperCase();
    if (label.includes("BTN") || label.includes("CO")) {
      return "late";
    }
    if (label.includes("HJ") || label.includes("MP")) {
      return "middle";
    }
    if (label.includes("UTG") || label.includes("SB") || label.includes("BB")) {
      return "early";
    }
    const seatCount = gameState.players.length;
    if (seatCount <= 1) {
      return "early";
    }
    const playerIndex = gameState.players.findIndex((item) => item.id === player.id);
    const dealerIndex = gameState.players.findIndex((item) => item.id === gameState.dealerId);
    if (playerIndex < 0 || dealerIndex < 0) {
      return "early";
    }
    const offset = (playerIndex - dealerIndex + seatCount) % seatCount;
    if (seatCount <= 3) {
      return offset === 0 ? "late" : "early";
    }
    if (seatCount === 4) {
      return offset === 0 || offset === seatCount - 1 ? "late" : "early";
    }
    if (offset === 0 || offset === seatCount - 1) {
      return "late";
    }
    if (offset === 1 || offset === seatCount - 2) {
      return "middle";
    }
    return "early";
  }
  normalize(dist, validActions) {
    if (validActions.length === 0) {
      return {};
    }
    let total = 0;
    for (const action of validActions) {
      total += dist[action] || 0;
    }
    if (total === 0) {
      const equal = 1 / validActions.length;
      const fallback = {};
      validActions.forEach((a) => fallback[a] = equal);
      return fallback;
    }
    const normalized = {};
    validActions.forEach((a) => {
      normalized[a] = (dist[a] || 0) / total;
    });
    return normalized;
  }
};
var rankToValue = (rank) => {
  const mapping = {
    "2": 2,
    "3": 3,
    "4": 4,
    "5": 5,
    "6": 6,
    "7": 7,
    "8": 8,
    "9": 9,
    "10": 10,
    J: 11,
    Q: 12,
    K: 13,
    A: 14
  };
  return mapping[rank] || 0;
};

// src/app/ai/engine/actionSampler.ts
var ActionSampler = class {
  constructor(config, profile = getAIProfile("simple")) {
    this.config = config;
    this.profile = profile;
  }
  setProfile(profile) {
    this.profile = profile;
  }
  /**
   * @param random 动作抽样随机流。缺省用 `Math.random`；AI 建议会传入自己的一条，
   *               避免「打开建议面板」消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  makeDecision(context, random = Math.random) {
    const fallback = context.callAmount > 0 ? "call" : "check";
    const action = this.pickAction(context.distribution, fallback, random);
    if (action === "call") {
      return { action: "call", amount: context.callAmount };
    }
    if (action === "raise") {
      const amount = this.calculateRaiseAmount(context);
      if (amount <= 0) {
        return {
          action: fallback,
          amount: fallback === "call" ? context.callAmount : 0
        };
      }
      return { action: "raise", amount };
    }
    return { action, amount: 0 };
  }
  pickAction(distribution, fallback, random) {
    const entries = Object.entries(distribution).filter(([, value]) => value > 0);
    if (entries.length === 0) {
      return fallback;
    }
    const total = entries.reduce((sum, [, value]) => sum + value, 0);
    if (total <= 0) {
      return fallback;
    }
    let roll = random() * total;
    for (const [action, value] of entries) {
      roll -= value;
      if (roll <= 0) {
        return action;
      }
    }
    return entries[0][0];
  }
  calculateRaiseAmount(context) {
    if (context.maxRaise <= 0) {
      return 0;
    }
    const preflopQuickRaise = this.getPreflopThreeBbRaise(context);
    if (preflopQuickRaise > 0) {
      return Math.min(preflopQuickRaise, context.maxRaise);
    }
    let baseAmount = 0;
    switch (context.handCategory) {
      case "nuts":
      case "strongMade":
        baseAmount = context.pot * 0.9;
        break;
      case "mediumMade":
      case "draw":
        baseAmount = context.pot * 0.6;
        break;
      case "weak":
      case "air":
        baseAmount = context.pot * 0.4;
        break;
      default:
        baseAmount = context.pot * 0.5;
        break;
    }
    const minPotBasedAmount = context.gameStage === "preflop" ? 0 : Math.floor(context.pot * this.profile.rules.minPostflopRaisePotRatio);
    const rawAmount = Math.max(context.minRaiseSize, Math.floor(baseAmount), minPotBasedAmount);
    return Math.min(rawAmount, context.maxRaise);
  }
  getPreflopThreeBbRaise(context) {
    if (context.gameStage !== "preflop") {
      return 0;
    }
    if (context.bigBlind <= 0) {
      return 0;
    }
    const targetTotal = context.bigBlind * 3;
    const targetRaiseSize = targetTotal - context.currentBet;
    if (targetRaiseSize < context.minRaiseSize) {
      return 0;
    }
    return targetRaiseSize;
  }
};

// src/app/ai/board/boardAnalyzer.ts
var BoardAnalyzer = class {
  // 分析牌面
  analyzeBoard(communityCards) {
    if (communityCards.length === 0) {
      return this.getEmptyBoardAnalysis();
    }
    const suits2 = this.countSuits(communityCards);
    const ranks2 = this.countRanks(communityCards);
    const isWet = this.isBoardWet(communityCards, suits2, ranks2);
    const hasFlushDraw = this.hasFlushPotential(suits2);
    const hasStraightDraw = this.hasStraightPotential(ranks2);
    const hasPair = this.hasPairOnBoard(ranks2);
    const hasThreeOfAKind = this.hasThreeOfAKindOnBoard(ranks2);
    const highCard = this.getHighCard(communityCards);
    const potential = this.calculateBoardPotential(isWet, hasFlushDraw, hasStraightDraw, hasPair, hasThreeOfAKind);
    return {
      isWet,
      hasFlushDraw,
      hasStraightDraw,
      hasPair,
      hasThreeOfAKind,
      highCard,
      suits: suits2,
      ranks: ranks2,
      potential
    };
  }
  // 获取空牌面分析
  getEmptyBoardAnalysis() {
    return {
      isWet: false,
      hasFlushDraw: false,
      hasStraightDraw: false,
      hasPair: false,
      hasThreeOfAKind: false,
      highCard: "2",
      suits: {},
      ranks: {},
      potential: 0
    };
  }
  // 统计花色
  countSuits(cards) {
    const suits2 = {};
    cards.forEach((card) => {
      suits2[card.suit] = (suits2[card.suit] || 0) + 1;
    });
    return suits2;
  }
  // 统计牌值
  countRanks(cards) {
    const ranks2 = {};
    cards.forEach((card) => {
      ranks2[card.rank] = (ranks2[card.rank] || 0) + 1;
    });
    return ranks2;
  }
  // 判断牌面是否湿润
  isBoardWet(cards, suits2, ranks2) {
    return this.hasFlushPotential(suits2) || this.hasStraightPotential(ranks2) || this.hasPairOnBoard(ranks2);
  }
  // 判断是否有同花潜力
  hasFlushPotential(suits2) {
    return Object.values(suits2).some((count) => count >= 3);
  }
  // 判断是否有顺子潜力
  hasStraightPotential(ranks2) {
    return Object.keys(ranks2).length >= 3;
  }
  // 判断牌面是否有对子
  hasPairOnBoard(ranks2) {
    return Object.values(ranks2).some((count) => count >= 2);
  }
  // 判断牌面是否有三条
  hasThreeOfAKindOnBoard(ranks2) {
    return Object.values(ranks2).some((count) => count >= 3);
  }
  // 获取牌面最大的牌
  getHighCard(cards) {
    const rankOrder = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
    let highCard = "2";
    let highIndex = 0;
    cards.forEach((card) => {
      const index = rankOrder.indexOf(card.rank);
      if (index > highIndex) {
        highIndex = index;
        highCard = card.rank;
      }
    });
    return highCard;
  }
  // 计算牌面潜力值
  calculateBoardPotential(isWet, hasFlushDraw, hasStraightDraw, hasPair, hasThreeOfAKind) {
    let potential = 0;
    if (isWet) potential += 0.3;
    if (hasFlushDraw) potential += 0.2;
    if (hasStraightDraw) potential += 0.2;
    if (hasPair) potential += 0.15;
    if (hasThreeOfAKind) potential += 0.25;
    return Math.min(1, potential);
  }
  // 分析牌面对特定手牌的影响
  analyzeBoardForHand(communityCards, holeCards) {
    const allCards = [...communityCards, ...holeCards];
    return this.analyzeBoard(allCards);
  }
};

// src/app/ai/utils/monteCarlo.ts
var MonteCarloSimulator = class {
  constructor() {
    this.handEvaluator = new HandEvaluator();
  }
  // 模拟手牌胜率
  simulate(holeCards, communityCards, opponents = 1, simulations = 1e3) {
    let wins = 0;
    let ties = 0;
    let losses = 0;
    for (let i = 0; i < simulations; i++) {
      const opponentHoleCards = this.simulateOpponentHoleCards(holeCards, communityCards, opponents);
      const simulatedCommunityCards = this.simulateCommunityCards(communityCards);
      const playerHand = this.handEvaluator.evaluateHand(holeCards, simulatedCommunityCards);
      let bestOpponentHand = null;
      for (const opponentCards of opponentHoleCards) {
        const opponentHand = this.handEvaluator.evaluateHand(opponentCards, simulatedCommunityCards);
        if (!bestOpponentHand || this.handEvaluator.compareHands(opponentHand, bestOpponentHand) > 0) {
          bestOpponentHand = opponentHand;
        }
      }
      if (bestOpponentHand) {
        const result = this.handEvaluator.compareHands(playerHand, bestOpponentHand);
        if (result > 0) {
          wins++;
        } else if (result < 0) {
          losses++;
        } else {
          ties++;
        }
      }
    }
    const winRate = wins / simulations;
    const tieRate = ties / simulations;
    const loseRate = losses / simulations;
    const confidence = 1 - 1 / Math.sqrt(simulations);
    return {
      winRate,
      tieRate,
      loseRate,
      simulations,
      confidence
    };
  }
  // 模拟对手手牌
  simulateOpponentHoleCards(holeCards, communityCards, opponents) {
    const opponentHoleCards = [];
    for (let i = 0; i < opponents; i++) {
      opponentHoleCards.push([
        { suit: "hearts", rank: "A" },
        { suit: "spades", rank: "K" }
      ]);
    }
    return opponentHoleCards;
  }
  // 模拟剩余的公共牌
  simulateCommunityCards(communityCards) {
    const additionalCards = [];
    const currentCount = communityCards.length;
    const neededCount = 5 - currentCount;
    for (let i = 0; i < neededCount; i++) {
      additionalCards.push({
        suit: ["hearts", "spades", "clubs", "diamonds"][Math.floor(Math.random() * 4)],
        rank: ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"][Math.floor(Math.random() * 13)]
      });
    }
    return [...communityCards, ...additionalCards];
  }
  // 并行模拟（提高性能）
  async parallelSimulate(holeCards, communityCards, opponents = 1, simulations = 1e3, threads = 4) {
    return this.simulate(holeCards, communityCards, opponents, simulations);
  }
};

// src/app/ai/engine/AIManager.ts
var AIManager = class {
  constructor(config = defaultConfig, profile) {
    const baseProfile = profile ? { ...profile } : getAIProfile("simple");
    this.config = { ...config };
    this.styleProfile = profile ? { ...baseProfile.style } : this.buildStyleProfile(config);
    this.profile = {
      ...baseProfile,
      config: { ...this.config },
      style: { ...this.styleProfile },
      rules: { ...baseProfile.rules }
    };
    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
    this.actionSampler = new ActionSampler(this.config, this.profile);
    this.handEvaluator = new HandEvaluator();
    this.equityCalculator = new EquityCalculator(this.config.monteCarloSamples);
    this.boardAnalyzer = new BoardAnalyzer();
    this.monteCarloSimulator = new MonteCarloSimulator();
  }
  /**
   * @param random 规则策略的抽样随机流（权益模拟 + 动作采样）。
   *               AI 建议会传入自己的一条，避免规则估值与回退消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  chooseAction(player, gameState, equityEstimate, random = Math.random) {
    const boardAnalysis = this.boardAnalyzer.analyzeBoard(gameState.communityCards);
    const handRank = this.handEvaluator.evaluateHand(player.cards, gameState.communityCards);
    const equityResult = equityEstimate ?? this.equityCalculator.calculateEquity(player.cards, gameState.communityCards, 1, random);
    const strategyResult = this.strategyEngine.generateDecision(player, gameState, equityEstimate, random);
    const callAmount = strategyResult.callAmount;
    const minRaiseSize = Math.max(1, gameState.lastRaiseSize || gameState.minBet);
    const maxRaise = Math.max(0, player.chips - callAmount);
    const samplerDecision = this.actionSampler.makeDecision({
      distribution: strategyResult.distribution,
      callAmount,
      minRaiseSize,
      maxRaise,
      currentBet: gameState.currentBet,
      bigBlind: gameState.minBet,
      gameStage: gameState.gameStage,
      pot: gameState.pot,
      handCategory: strategyResult.handCategory,
      boardTexture: strategyResult.boardTexture,
      style: this.styleProfile
    }, random);
    const decision = this.integrateDecisions(
      samplerDecision,
      handRank,
      equityResult,
      boardAnalysis,
      strategyResult
    );
    if (equityEstimate) decision.insights.context.rangeEquity = equityEstimate.diagnostics;
    return decision;
  }
  integrateDecisions(samplerDecision, handRank, equityResult, boardAnalysis, strategyResult) {
    const action = samplerDecision.action;
    const amount = samplerDecision.amount;
    const confidence = this.calculateConfidence(handRank, equityResult, boardAnalysis);
    const reasoning = this.generateReasoning(action, handRank, equityResult, boardAnalysis);
    const insights = {
      context: {
        equity: strategyResult.abstractState.equity,
        potOdds: strategyResult.abstractState.potOdds,
        spr: strategyResult.abstractState.spr,
        boardTexture: strategyResult.boardTexture,
        handCategory: strategyResult.handCategory
      },
      strategy: {
        distribution: { ...strategyResult.distribution },
        validActions: [...strategyResult.validActions],
        rules: { ...this.profile.rules }
      }
    };
    return {
      action,
      amount,
      confidence,
      reasoning,
      insights
    };
  }
  calculateConfidence(handRank, equityResult, boardAnalysis) {
    const handStrength = handRank.strength || 0.5;
    const winRate = equityResult.winRate || 0.5;
    const boardPotential = boardAnalysis.potential || 0.5;
    return (handStrength + winRate + boardPotential) / 3;
  }
  generateReasoning(action, handRank, equityResult, boardAnalysis) {
    const safeRatio = (value) => {
      const num = typeof value === "number" && Number.isFinite(value) ? value : 0.5;
      return Math.min(1, Math.max(0, num));
    };
    const handStrength = safeRatio(handRank?.strength);
    const winRate = safeRatio(equityResult?.winRate);
    const boardPotential = safeRatio(boardAnalysis?.potential);
    switch (action) {
      case "call":
        return `\u624B\u724C\u5F3A\u5EA6\u7EA6 ${(handStrength * 100).toFixed(0)}%\uFF0C\u80DC\u7387\u7EA6 ${(winRate * 100).toFixed(0)}%\uFF0C\u56E0\u6B64\u9009\u62E9\u8DDF\u6CE8\u3002`;
      case "check":
        return "\u5F53\u524D\u65E0\u9700\u6295\u5165\u7B79\u7801\uFF0C\u9009\u62E9\u8FC7\u724C\u4EE5\u63A7\u5236\u5E95\u6C60\u3002";
      case "raise":
        return `\u724C\u9762\u6F5C\u529B\u7EA6 ${(boardPotential * 100).toFixed(0)}%\uFF0C\u9884\u8BA1\u53EF\u901A\u8FC7\u52A0\u6CE8\u83B7\u5F97\u66F4\u9AD8\u6536\u76CA\u3002`;
      case "fold":
        return "\u5F53\u524D\u724C\u529B\u4E0E\u8D54\u7387\u4E0D\u652F\u6301\u7EE7\u7EED\u6295\u5165\uFF0C\u9009\u62E9\u5F03\u724C\u3002";
      default:
        return `\u6839\u636E\u5F53\u524D\u5C40\u52BF\u9009\u62E9 ${action}\u3002`;
    }
  }
  getConfig() {
    return { ...this.config };
  }
  setConfig(config) {
    this.config = { ...config };
    this.styleProfile = this.buildStyleProfile(config);
    this.profile = {
      ...this.profile,
      config: { ...this.config },
      style: { ...this.styleProfile }
    };
    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
    this.actionSampler = new ActionSampler(this.config, this.profile);
    this.equityCalculator = new EquityCalculator(config.monteCarloSamples);
  }
  getDifficulty() {
    return this.profile.id === "jax" ? "hard" : "easy";
  }
  setDifficulty(difficulty) {
    switch (difficulty) {
      case "easy":
        this.setProfile(getAIProfile("simple"));
        break;
      case "medium":
      case "hard":
        this.setProfile(getAIProfile("jax"));
        break;
      default:
        this.setProfile(getAIProfile("simple"));
        break;
    }
  }
  buildStyleProfile(config) {
    return {
      aggression: config.aggression,
      bluffRate: config.bluffRate,
      semiBluffRate: 0.2,
      looseFactor: 0.1,
      betSizing: 0.6
    };
  }
  setStyleProfile(style) {
    this.styleProfile = { ...style };
    this.profile = {
      ...this.profile,
      style: { ...this.styleProfile }
    };
    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
  }
  setProfile(profile) {
    this.profile = {
      ...profile,
      config: { ...profile.config },
      style: { ...profile.style },
      rules: { ...profile.rules }
    };
    this.config = { ...this.profile.config };
    this.styleProfile = { ...this.profile.style };
    this.strategyEngine = new StrategyEngine(this.styleProfile, this.profile);
    this.actionSampler = new ActionSampler(this.config, this.profile);
    this.equityCalculator = new EquityCalculator(this.config.monteCarloSamples);
  }
  getProfileId() {
    return this.profile.id;
  }
};

// src/app/ai/engine/AIStateMapper.ts
var AIStateMapper = class {
  mapSnapshot(snapshot, humanPlayerId = 0, viewerPlayerId) {
    const players = snapshot.players.map((player) => this.mapPlayer(player, humanPlayerId, viewerPlayerId));
    const dealer = snapshot.players.find((player) => player.isDealer);
    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
    return {
      players,
      communityCards: snapshot.communityCards.map((card) => ({ suit: card.suit, rank: card.rank })),
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      minBet: snapshot.blinds.big,
      gameStage: this.mapStage(snapshot.state),
      currentPlayerId: currentPlayer?.id ?? humanPlayerId,
      dealerId: dealer?.id ?? humanPlayerId,
      activePlayers: players.filter((player) => player.inGame && player.isActive).length
    };
  }
  mapPlayer(player, humanPlayerId, viewerPlayerId) {
    const isAI = player.isAI ?? player.id !== humanPlayerId;
    const canSeeCards = viewerPlayerId === void 0 || player.id === viewerPlayerId;
    return {
      id: player.id,
      name: player.name,
      chips: player.chips,
      cards: canSeeCards ? player.cards.map((card) => ({ suit: card.suit, rank: card.rank })) : [],
      isActive: player.isActive,
      inGame: player.inGame,
      chipsInPot: player.chipsInPot,
      hasActed: player.hasActed,
      isAI,
      position: player.position ?? "Unknown"
    };
  }
  mapStage(state) {
    if (state === "waiting") return "idle";
    if (state === "betting") return "preflop";
    return state;
  }
};

// src/app/ai/evaluation/jaxEquity.ts
import pokersolver2 from "pokersolver";

// src/app/ai/evaluation/opponentRange.ts
var suits = ["hearts", "spades", "clubs", "diamonds"];
var ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
var deck = suits.flatMap((suit) => ranks.map((rank) => ({ suit, rank })));
var straightMasks = Array.from({ length: 9 }, (_, index) => 31 << index);
straightMasks.push(1 << 12 | 15);
function combination2(first, second) {
  const high = Math.max(first % 13, second % 13);
  const low = Math.min(first % 13, second % 13);
  const suited = Math.floor(first / 13) === Math.floor(second / 13);
  const connected = high - low <= 2;
  const preflopStrength = high === low ? 0.55 + high * 0.035 : 0.06 + high * 0.037 + low * 0.021 + Number(suited) * 0.09 + Number(connected) * 0.06;
  return { first, second, preflopStrength, speculative: Number(suited && (connected || high === 12)) };
}
function collectRangeEvidence(actions, bigBlind) {
  const byPlayer = /* @__PURE__ */ new Map();
  let preflopRaises = 0;
  for (const action of actions) {
    if (action.action === "fold" || action.stage === "showdown" || action.stage === "waiting") continue;
    const toCall = Math.max(0, action.previousBet - action.previousContribution);
    const postflopPressure = (action.action === "raise" ? action.amount - toCall : action.amount) / Math.max(bigBlind, action.previousPot + (action.action === "raise" ? toCall : 0));
    const preflop = action.stage === "betting";
    let kind = action.action;
    if (preflop && action.action === "raise") {
      kind = preflopRaises === 0 ? "open" : "reraise";
      preflopRaises++;
    } else if (!preflop && action.action === "raise" && action.previousBet === 0) {
      kind = "bet";
    }
    const pressure = Math.min(3, Math.max(0, preflop ? action.amount / (3 * bigBlind) : postflopPressure));
    const records = byPlayer.get(action.playerId) ?? [];
    records.push({ stage: action.stage, kind, pressure });
    byPlayer.set(action.playerId, records);
  }
  return byPlayer;
}
function makeBoard(cards) {
  const ranks2 = new Uint8Array(13);
  const suits2 = new Uint8Array(4);
  let mask = 0;
  let high = 0;
  for (const id of cards) {
    const rank = id % 13;
    ranks2[rank]++;
    suits2[Math.floor(id / 13)]++;
    mask |= 1 << rank;
    high = Math.max(high, rank);
  }
  let pairs = 0;
  for (let rank = 0; rank < ranks2.length; rank++) {
    if (ranks2[rank] >= 2) pairs |= 1 << rank;
  }
  return { ranks: ranks2, suits: suits2, mask, high, pairs, length: cards.length };
}
function postflopStrength(combo, board) {
  const first = combo.first % 13;
  const second = combo.second % 13;
  const firstSuit = Math.floor(combo.first / 13);
  const secondSuit = Math.floor(combo.second / 13);
  const high = Math.max(first, second);
  const pair = first === second;
  const firstCopies = board.ranks[first] + 1 + Number(pair);
  const secondCopies = board.ranks[second] + 1 + Number(pair);
  const firstSuitCount = board.suits[firstSuit] + 1 + Number(firstSuit === secondSuit);
  const secondSuitCount = board.suits[secondSuit] + 1 + Number(firstSuit === secondSuit);
  const suitedCount = Math.max(firstSuitCount, secondSuitCount);
  const rankMask = board.mask | 1 << first | 1 << second;
  let straight = false;
  let straightDraw = false;
  for (const mask of straightMasks) {
    const missing = mask & ~rankMask;
    if (missing === 0 && (mask & board.mask) !== mask) straight = true;
    if (missing !== 0 && (missing & missing - 1) === 0 && (mask & rankMask) !== (mask & board.mask)) straightDraw = true;
  }
  const copies = Math.max(firstCopies, secondCopies);
  const firstPairs = board.pairs | (secondCopies >= 2 ? 1 << second : 0);
  const secondPairs = board.pairs | (firstCopies >= 2 ? 1 << first : 0);
  const fullHouse = firstCopies >= 3 && (firstPairs & ~(1 << first)) !== 0 || secondCopies >= 3 && (secondPairs & ~(1 << second)) !== 0;
  const pocketOverpair = pair && high > board.high;
  const topPair = (first === board.high || second === board.high) && copies >= 2;
  let strength = 0.07 + high * 0.013;
  if (copies >= 4) strength = 0.99;
  else if (fullHouse) strength = 0.98;
  else if (suitedCount >= 5) strength = 0.97;
  else if (straight) strength = 0.94;
  else if (copies === 3) strength = 0.89;
  else if (!pair && firstCopies === 2 && secondCopies === 2) strength = 0.84;
  else if (pocketOverpair || topPair) strength = 0.71;
  else if (copies === 2) strength = 0.45 + high * 9e-3;
  if (board.length < 5 && strength < 0.84) {
    strength += Number(suitedCount === 4) * 0.16 + Number(straightDraw) * 0.11;
  }
  return strength;
}
function scoreBoardCombinations(combos, board, modeledStreets) {
  const scores = /* @__PURE__ */ new Map();
  const streets = ["flop", "turn", "river"];
  for (const [index, street] of streets.entries()) {
    const count = index + 3;
    if (board.length < count) break;
    if (!modeledStreets.has(street)) continue;
    const streetBoard = makeBoard(board.slice(0, count));
    scores.set(street, Float64Array.from(combos, (combo) => postflopStrength(combo, streetBoard)));
  }
  return scores;
}
function rangeWeight(combo, index, evidence, boards, openPosition) {
  let weight = 1;
  for (const { stage, kind, pressure } of evidence) {
    if (stage === "betting") {
      const strength = combo.preflopStrength;
      const threshold = kind === "open" ? 0.63 - openPosition : kind === "reraise" ? 0.8 - openPosition * 0.4 : 0.47;
      if (kind === "check") {
        weight *= 1 - 0.35 * strength;
      } else {
        const continueStrength = strength + (kind === "call" ? 0.11 * combo.speculative : 0);
        const support = 1 / (1 + Math.exp(-12 * (continueStrength - threshold - pressure * 0.035)));
        weight *= 0.05 + 0.95 * support;
      }
    } else {
      const strength = boards.get(stage)?.[index];
      if (strength === void 0) continue;
      if (kind === "check") {
        weight *= 1 - strength * 0.3;
      } else {
        const threshold = kind === "raise" ? 0.66 : kind === "bet" ? 0.52 : 0.37;
        const support = 1 / (1 + Math.exp(-11 * (strength - threshold - pressure * 0.13)));
        weight *= 0.07 + 0.93 * support;
      }
    }
  }
  return weight;
}

// src/app/ai/evaluation/jaxEquity.ts
var SAMPLE_LIMIT = 192;
var ACTION_LIMIT = 96;
var COLLISION_RETRIES = 12;
var combinations = deck.flatMap((_, first) => deck.slice(first + 1).map((_2, offset) => combination2(first, first + offset + 1)));
var keyOf = ({ rank, suit }) => `${rank}:${suit}`;
var cardIds = new Map(deck.map((card, id) => [keyOf(card), id]));
var solverCards = deck.map(({ rank, suit }) => `${rank === "10" ? "T" : rank}${suit[0]}`);
function positionAllowance(snapshot, player) {
  const seats = snapshot.publicHand?.seats ?? [];
  const dealerId = snapshot.players.find((seat) => seat.isDealer)?.id;
  const dealerIndex = seats.findIndex((seat) => seat.playerId === dealerId);
  const playerIndex = seats.findIndex((seat) => seat.playerId === player.id);
  if (dealerIndex < 0 || playerIndex < 0) return 0;
  const offset = (playerIndex - dealerIndex + seats.length) % seats.length;
  if (offset === 0) return 0.18;
  if (offset <= 2) return 0.02;
  if (offset === seats.length - 1) return 0.14;
  return offset === seats.length - 2 ? 0.07 : 0;
}
function makeCumulativeWeights(combos, evidence, boards, position) {
  let total = 0;
  const cumulative = Float64Array.from(combos, (combo, index) => {
    total += rangeWeight(combo, index, evidence, boards, position);
    return total;
  });
  return Number.isFinite(total) && total > 0 ? cumulative : void 0;
}
function drawWeighted(combos, cumulative, random) {
  const target = random() * cumulative[cumulative.length - 1];
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const middle = low + high >>> 1;
    if (cumulative[middle] > target) high = middle;
    else low = middle + 1;
  }
  return combos[low];
}
function drawUnused(available, used, random) {
  let remaining = 0;
  for (const card of available) if (!used[card]) remaining++;
  let index = Math.floor(random() * remaining);
  for (const card of available) {
    if (!used[card] && index-- === 0) {
      used[card] = 1;
      return card;
    }
  }
  throw new Error("Jax sampled more cards than the deck contains");
}
function contributionLayers(snapshot, hero, callAmount) {
  const publicHand = snapshot.publicHand;
  if (!publicHand) return void 0;
  const seats = new Map(publicHand.seats.map((seat) => [seat.playerId, seat.totalContribution]));
  if (seats.size !== publicHand.seats.length || !seats.has(hero.id) || [...seats.values()].some((chips) => !Number.isFinite(chips) || chips < 0) || snapshot.players.some((player) => (player.inGame || player.chipsInPot > 0) && !seats.has(player.id)) || Math.abs([...seats.values()].reduce((sum, chips) => sum + chips, 0) - snapshot.pot) > 1e-3) {
    return void 0;
  }
  const layers = buildPotLayers(snapshot.players.map((player) => {
    const committed = (seats.get(player.id) ?? 0) + (player.id === hero.id ? callAmount : 0);
    return {
      playerId: player.id,
      committed,
      eligible: player.inGame && player.isActive,
      // Funded opponents can still match a layer, up to their remaining stack.
      ...player.id !== hero.id && player.inGame && player.isActive ? { eligibleThrough: committed + player.chips } : {}
    };
  }));
  const liveIds = snapshot.players.filter((player) => player.inGame && player.isActive).map((player) => player.id);
  return inheritMatchedPotEligibility(layers, liveIds).filter((layer) => layer.eligiblePlayerIds.includes(hero.id));
}
function estimateJaxEquity(snapshot, hero, validActions, random = Math.random) {
  const start = performance.now();
  const callAmount = validActions.includes("call") ? Math.max(0, Math.min(hero.chips, snapshot.currentBet - hero.chipsInPot)) : 0;
  const opponents = snapshot.players.filter((player) => player.id !== hero.id && player.inGame && player.isActive);
  const layers = contributionLayers(snapshot, hero, callAmount);
  const contested = layers?.filter((layer) => !layer.isUncalled);
  const eligiblePot = contested?.reduce((sum, layer) => sum + layer.amount, 0) ?? snapshot.pot + callAmount;
  const uncalled = layers?.filter((layer) => layer.isUncalled).reduce((sum, layer) => sum + layer.amount, 0) ?? 0;
  const potOdds = eligiblePot > 0 ? Math.max(0, callAmount - uncalled) / eligiblePot : 0;
  const diagnostics = {
    source: "uniform",
    samples: 0,
    weightedOpponents: 0,
    uniformOpponents: opponents.length,
    collisionFallbacks: 0,
    eligiblePot,
    callAmount,
    durationMs: 0
  };
  const finish = (winRate, tieRate, equity) => {
    diagnostics.durationMs = performance.now() - start;
    return { winRate, tieRate, loseRate: 1 - winRate - tieRate, equity, simulations: diagnostics.samples, callAmount, potOdds, diagnostics };
  };
  const knownCards = [...hero.cards, ...snapshot.communityCards].map((card) => cardIds.get(keyOf(card)));
  const knownIds = new Set(knownCards);
  if (hero.cards.length !== 2 || ![0, 3, 4, 5].includes(snapshot.communityCards.length) || knownIds.has(void 0) || knownIds.size !== knownCards.length || opponents.length > 5) {
    diagnostics.source = "unavailable";
    diagnostics.fallbackReason = "invalid-known-cards";
    return finish(0, 0, 0);
  }
  const actionHistory = snapshot.publicHand?.actions;
  let evidence;
  if (!actionHistory) diagnostics.fallbackReason = "missing-history";
  else if (!layers) diagnostics.fallbackReason = "invalid-history";
  else if (actionHistory.length > ACTION_LIMIT) diagnostics.fallbackReason = "history-budget";
  else evidence = collectRangeEvidence(actionHistory, Math.max(1, snapshot.blinds.big));
  const available = deck.flatMap((_, id) => knownIds.has(id) ? [] : [id]);
  const knownBoard = knownCards.slice(2);
  const opponentEvidence = opponents.map((player) => evidence?.get(player.id) ?? []);
  const combos = opponentEvidence.some((actions) => actions.length) ? combinations.filter(({ first, second }) => !knownIds.has(first) && !knownIds.has(second)) : [];
  const modeledStreets = new Set(opponentEvidence.flatMap((actions) => actions.map((action) => action.stage)));
  const boards = scoreBoardCombinations(combos, knownBoard, modeledStreets);
  const ranges = opponents.map((player, index) => {
    const actions = opponentEvidence[index];
    return actions.length ? makeCumulativeWeights(combos, actions, boards, positionAllowance(snapshot, player)) : void 0;
  });
  diagnostics.weightedOpponents = ranges.filter(Boolean).length;
  diagnostics.uniformOpponents = opponents.length - diagnostics.weightedOpponents;
  if (diagnostics.weightedOpponents > 0) diagnostics.source = "weighted";
  else diagnostics.fallbackReason ?? (diagnostics.fallbackReason = "no-range-evidence");
  if (!opponents.length) return finish(1, 0, 1);
  const showdowns = contested?.length ? contested : [{ amount: 1, eligiblePlayerIds: [hero.id, ...opponents.map((player) => player.id)] }];
  const showdownTotal = showdowns.reduce((sum, layer) => sum + layer.amount, 0);
  const opponentIndices = new Map(opponents.map((player, index) => [player.id, index]));
  const pots = showdowns.map((layer) => ({
    weight: layer.amount / showdownTotal,
    opponents: layer.eligiblePlayerIds.filter((id) => id !== hero.id).map((id) => opponentIndices.get(id))
  }));
  let wins = 0;
  let ties = 0;
  let totalShare = 0;
  const used = new Uint8Array(52);
  for (let sample = 0; sample < SAMPLE_LIMIT; sample++) {
    used.fill(0);
    const hands = new Array(opponents.length);
    for (let seat = 0; seat < opponents.length; seat++) {
      const index = (seat + sample) % opponents.length;
      const cumulative = ranges[index];
      if (cumulative) {
        for (let attempt = 0; attempt < COLLISION_RETRIES; attempt++) {
          const { first, second } = drawWeighted(combos, cumulative, random);
          if (used[first] || used[second]) continue;
          used[first] = used[second] = 1;
          hands[index] = [first, second];
          break;
        }
        if (!hands[index]) diagnostics.collisionFallbacks++;
      }
      hands[index] ?? (hands[index] = [drawUnused(available, used, random), drawUnused(available, used, random)]);
    }
    const runout = [...knownBoard];
    while (runout.length < 5) runout.push(drawUnused(available, used, random));
    const boardCards = runout.map((card) => solverCards[card]);
    const heroHand = pokersolver2.Hand.solve([solverCards[knownCards[0]], solverCards[knownCards[1]], ...boardCards]);
    const solved = hands.map((hand) => pokersolver2.Hand.solve([solverCards[hand[0]], solverCards[hand[1]], ...boardCards]));
    for (const pot of pots) {
      const winners = pokersolver2.Hand.winners([heroHand, ...pot.opponents.map((index) => solved[index])]);
      if (!winners.includes(heroHand)) continue;
      totalShare += pot.weight / winners.length;
      if (winners.length === 1) wins += pot.weight;
      else ties += pot.weight;
    }
  }
  diagnostics.samples = SAMPLE_LIMIT;
  return finish(wins / SAMPLE_LIMIT, ties / SAMPLE_LIMIT, totalShare / SAMPLE_LIMIT);
}

// src/app/ai/learning/opponentModel.ts
var OpponentModel = class {
  constructor() {
    this.alpha = 0.1;
    this.minHandsForAdapt = 20;
    this.stats = /* @__PURE__ */ new Map();
  }
  reset() {
    this.stats.clear();
  }
  beginHand(playerIds) {
    for (const id of playerIds) {
      const stat = this.ensureStats(id);
      if (stat.handsSeen > 0) {
        this.updateMetric(stat.vpip, stat.current.vpip ? 1 : 0);
        this.updateMetric(stat.pfr, stat.current.pfr ? 1 : 0);
      }
      stat.handsSeen += 1;
      stat.current = { vpip: false, pfr: false };
    }
  }
  recordAction(playerId, stage, action, amountToCall) {
    const stat = this.ensureStats(playerId);
    if (stage === "betting") {
      if ((action === "call" || action === "raise") && amountToCall > 0) {
        stat.current.vpip = true;
      }
      if (action === "raise") {
        stat.current.pfr = true;
      }
    }
    if (stage === "flop" || stage === "turn" || stage === "river") {
      if (action === "raise") {
        this.updateMetric(stat.afq, 1);
      } else if (action === "call" || action === "check") {
        this.updateMetric(stat.afq, 0);
      }
    }
    if (amountToCall > 0) {
      if (action === "fold") {
        this.updateMetric(stat.foldToBet, 1);
      } else if (action === "call" || action === "raise") {
        this.updateMetric(stat.foldToBet, 0);
      }
    }
  }
  getAdaptiveStyle(baseStyle, viewerId, activePlayerIds) {
    const aggregate = this.getOpponentAggregate(viewerId, activePlayerIds);
    if (!aggregate) {
      return baseStyle;
    }
    const style = { ...baseStyle };
    if (aggregate.foldToBet > 0.55) {
      style.bluffRate += 0.05;
      style.semiBluffRate += 0.05;
    } else if (aggregate.foldToBet < 0.35) {
      style.bluffRate -= 0.05;
    }
    if (aggregate.vpip > 0.35) {
      style.bluffRate -= 0.05;
      style.aggression += 0.05;
    } else if (aggregate.vpip < 0.22) {
      style.bluffRate += 0.05;
    }
    if (aggregate.afq > 0.45) {
      style.looseFactor -= 0.05;
    } else if (aggregate.afq < 0.25) {
      style.looseFactor += 0.05;
      style.aggression += 0.05;
    }
    style.aggression = this.clamp(style.aggression, 0.05, 0.95);
    style.bluffRate = this.clamp(style.bluffRate, 0.05, 0.95);
    style.semiBluffRate = this.clamp(style.semiBluffRate, 0.05, 0.95);
    style.looseFactor = this.clamp(style.looseFactor, 0.05, 0.95);
    style.betSizing = this.clamp(style.betSizing, 0.05, 0.95);
    return style;
  }
  getOpponentAggregate(viewerId, activePlayerIds) {
    let weightSum = 0;
    let vpip = 0;
    let pfr = 0;
    let afq = 0;
    let foldToBet = 0;
    for (const id of activePlayerIds) {
      if (id === viewerId) {
        continue;
      }
      const stat = this.stats.get(id);
      if (!stat || stat.handsSeen < this.minHandsForAdapt) {
        continue;
      }
      const weight = stat.handsSeen;
      weightSum += weight;
      vpip += stat.vpip.value * weight;
      pfr += stat.pfr.value * weight;
      afq += stat.afq.value * weight;
      foldToBet += stat.foldToBet.value * weight;
    }
    if (weightSum <= 0) {
      return null;
    }
    return {
      vpip: vpip / weightSum,
      pfr: pfr / weightSum,
      afq: afq / weightSum,
      foldToBet: foldToBet / weightSum,
      handsSeen: weightSum
    };
  }
  ensureStats(playerId) {
    const existing = this.stats.get(playerId);
    if (existing) {
      return existing;
    }
    const stat = {
      handsSeen: 0,
      vpip: { value: 0, samples: 0 },
      pfr: { value: 0, samples: 0 },
      afq: { value: 0, samples: 0 },
      foldToBet: { value: 0, samples: 0 },
      current: { vpip: false, pfr: false }
    };
    this.stats.set(playerId, stat);
    return stat;
  }
  updateMetric(metric, value) {
    if (metric.samples === 0) {
      metric.value = value;
    } else {
      metric.value = this.alpha * value + (1 - this.alpha) * metric.value;
    }
    metric.samples += 1;
  }
  clamp(value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }
};

// src/app/ai/talibus/policy.ts
var STREETS = ["betting", "flop", "turn", "river"];
var BET_GRID = {
  betting: [2, 2.5, 3, 3.5],
  flop: [0.33, 0.67, 1, 1.5],
  turn: [0.5, 0.75, 1, 1.5],
  river: [0.33, 0.75, 1.25, 2]
};
var RAISE_GRID = {
  betting: [2, 2.3, 2.7, 3.2, 4],
  flop: [2, 2.5, 3, 3.5, 4.5],
  turn: [2, 2.5, 3, 3.75, 5],
  river: [1.8, 2.3, 3, 4, 5.5]
};
var RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A"];
var SUITS = ["clubs", "diamonds", "hearts", "spades"];
var POSITION_INDEX = [4, 5, 0, 1, 2, 3];
var isStage = (stage) => STREETS.some((street) => street === stage);
var isChipAmount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 4294967295;
function readPublicState(snapshot, playerId, validActions) {
  const hand = snapshot.publicHand;
  const hero = snapshot.players[snapshot.currentPlayerIndex];
  const dealerIndex = hand?.seats.findIndex((seat) => snapshot.players.some((player) => player.isDealer && player.id === seat.playerId)) ?? -1;
  if (!hand || hand.seats.length < 2 || hand.seats.length > 6 || dealerIndex < 0 || !hero || hero.id !== playerId || !hero.inGame || !hero.isActive || hero.chips <= 0 || !isStage(snapshot.state) || !isChipAmount(snapshot.blinds.big) || snapshot.blinds.big === 0 || !isChipAmount(hand.startingStack) || hand.startingStack === 0 || ![snapshot.pot, snapshot.currentBet, snapshot.lastRaiseSize].every(isChipAmount)) {
    return null;
  }
  const firstSeat = hand.seats.length === 2 ? dealerIndex : (dealerIndex + 1) % hand.seats.length;
  const seats = [];
  for (let offset = 0; offset < hand.seats.length; offset++) {
    const seat = hand.seats[(firstSeat + offset) % hand.seats.length];
    const player = snapshot.players.find((entry) => entry.id === seat.playerId);
    if (!player || ![seat.totalContribution, player.chips, player.chipsInPot].every(isChipAmount)) {
      return null;
    }
    seats.push({
      playerId: player.id,
      active: player.inGame && player.isActive,
      stack: player.chips,
      totalContribution: seat.totalContribution,
      streetContribution: player.chipsInPot
    });
  }
  const heroIndex = seats.findIndex((seat) => seat.playerId === playerId);
  if (heroIndex < 0 || seats.reduce((sum, seat) => sum + seat.totalContribution, 0) !== snapshot.pot) {
    return null;
  }
  return {
    street: snapshot.state,
    heroIndex,
    seats,
    holeCards: hero.cards,
    board: snapshot.communityCards,
    actions: hand.actions,
    bigBlind: snapshot.blinds.big,
    startingStack: hand.startingStack,
    pot: snapshot.pot,
    currentBet: snapshot.currentBet,
    minRaiseSize: snapshot.lastRaiseSize,
    validActions
  };
}
function sizedTargets(sizing) {
  const { street, pot, currentBet, contribution, bigBlind } = sizing;
  const opening = currentBet === 0;
  const grid = opening ? BET_GRID[street] : RAISE_GRID[street];
  return grid.map((size) => {
    let target;
    if (street === "betting") {
      target = Math.max(1, Math.round(size * (opening ? bigBlind : currentBet)));
    } else if (opening) {
      target = contribution + Math.max(1, Math.round(size * Math.max(1, pot)));
    } else {
      const reference = Math.max(bigBlind, currentBet - contribution);
      target = currentBet + Math.max(1, Math.round(size * reference));
    }
    return { size, target };
  });
}
function actionSpace(state) {
  const actions = /* @__PURE__ */ new Map();
  const can = (action) => state.validActions.includes(action);
  if (can("call")) {
    if (can("fold")) actions.set(0, { action: "fold", amount: 0 });
    actions.set(2, { action: "call", amount: 0 });
  }
  if (can("check")) actions.set(1, { action: "check", amount: 0 });
  const hero = state.seats[state.heroIndex];
  if (!can("raise")) return actions;
  const maximum = hero.stack + hero.streetContribution;
  const opening = state.currentBet === 0;
  const minimum = state.currentBet + (opening ? state.bigBlind : state.minRaiseSize);
  if (maximum <= state.currentBet) return actions;
  if (maximum < minimum) {
    actions.set(12, { action: "raise", amount: maximum - state.currentBet });
    return actions;
  }
  const targets = sizedTargets({ ...state, contribution: hero.streetContribution });
  const uniqueTotals = new Set(targets.map(({ target }) => Math.min(maximum, Math.max(minimum, target))));
  let slot = opening ? 3 : 7;
  for (const total of uniqueTotals) {
    actions.set(slot++, { action: "raise", amount: total - state.currentBet });
  }
  return actions;
}
function historyBucket(action, bigBlind) {
  if (action.action === "fold") return [0, 0];
  if (action.action === "check") return [1, 0];
  if (action.action === "call") return [2, 0];
  if (!isStage(action.stage)) return null;
  const opening = action.previousBet === 0;
  const minimum = action.previousBet + (opening ? bigBlind : action.minRaiseSize);
  if (action.allIn && action.totalTo < minimum) return [7, 0];
  const sizing = sizedTargets({
    street: action.stage,
    pot: action.previousPot,
    currentBet: action.previousBet,
    contribution: action.previousContribution,
    bigBlind
  });
  const distance = (target) => {
    const clamped = Math.min(action.allIn ? action.totalTo : Infinity, Math.max(minimum, target));
    return Math.abs(action.totalTo - clamped);
  };
  const closest = sizing.reduce((best, candidate) => distance(candidate.target) < distance(best.target) ? candidate : best);
  const amount = Math.min(1, Math.fround(closest.size) / 4);
  if (!opening) return [6, amount];
  return [amount <= Math.fround(0.33) ? 3 : amount <= Math.fround(0.66) ? 4 : 5, amount];
}
function encodeFeatures(state) {
  const output = new Float32Array(TALIBUS_INPUT_SIZE);
  const street = STREETS.indexOf(state.street);
  if (state.holeCards.length !== 2 || state.board.length !== (street === 0 ? 0 : street + 2)) {
    return null;
  }
  const cards = [...state.holeCards, ...state.board].map((card) => {
    const rank = RANKS.indexOf(card.rank);
    const suit = SUITS.indexOf(card.suit);
    return rank < 0 || suit < 0 ? -1 : rank * 4 + suit;
  });
  if (cards.includes(-1) || new Set(cards).size !== cards.length) return null;
  cards.forEach((card, index) => {
    output[(index < 2 ? 0 : 52) + card] = 1;
  });
  const hero = state.seats[state.heroIndex];
  const position = POSITION_INDEX[state.heroIndex];
  const { startingStack, seats } = state;
  output[104 + street] = 1;
  output[108 + position] = 1;
  output[114 + position] = 1;
  output[120] = state.pot / (startingStack * seats.length);
  output[121] = Math.min(hero.stack, Math.max(0, state.currentBet - hero.streetContribution)) / startingStack;
  output[122] = hero.stack / startingStack;
  output[123] = hero.streetContribution / startingStack;
  output[124] = seats.filter((seat) => seat.active).length / seats.length;
  seats.forEach((seat, index) => {
    output[125 + index] = seat.active ? 1 : 0;
    output[131 + index] = seat.stack / startingStack;
    output[137 + index] = seat.totalContribution / startingStack;
    output[143 + index] = seat.streetContribution / startingStack;
  });
  const preflopRaises = state.actions.filter((action) => action.stage === "betting" && action.action === "raise").length;
  output[149] = Math.min(1, preflopRaises / 6);
  for (const [index, action] of state.actions.slice(-24).entries()) {
    const actor = seats.findIndex((seat) => seat.playerId === action.playerId);
    const bucket = historyBucket(action, state.bigBlind);
    if (actor < 0 || !bucket) return null;
    const base = 150 + index * 15;
    output[base + bucket[0]] = 1;
    output[base + 8 + actor] = 1;
    output[base + 14] = bucket[1];
  }
  return output;
}
function encodeTalibusDecision(snapshot, playerId, validActions) {
  const state = readPublicState(snapshot, playerId, validActions);
  if (!state) return null;
  const features = encodeFeatures(state);
  if (!features) return null;
  const actions = actionSpace(state);
  const actionMask = new Float32Array(TALIBUS_ACTION_COUNT);
  for (const slot of actions.keys()) actionMask[slot] = 1;
  return { input: { features, actionMask }, actions };
}
function getTalibusDistribution(values, actions) {
  if (!(values instanceof Float32Array) || values.length !== TALIBUS_ACTION_COUNT || values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
    return null;
  }
  const distribution = [];
  let total = 0;
  for (const [slot, action] of actions) {
    const probability = values[slot];
    if (probability === 0) continue;
    const existing = distribution.find((entry) => entry.action === action.action && entry.amount === action.amount);
    if (existing) existing.probability += probability;
    else distribution.push({ ...action, probability });
    total += probability;
  }
  return total > 1e-12 ? distribution.map((action) => ({ ...action, probability: action.probability / total })) : null;
}

// src/app/utils/showdownUtils.ts
var uniqueNumbers = (values) => Array.from(new Set(values));
var getContestedPots = (pots) => {
  return pots.filter((pot) => !pot.isUncalled && (pot.eligiblePlayerIds?.length || 0) > 1);
};
var getShowdownDisplayWinnerIds = (pots = [], payouts = []) => {
  const contestedPots = getContestedPots(pots);
  const sourcePots = contestedPots.length > 0 ? contestedPots : pots.filter((pot) => !pot.isUncalled);
  const winnerIds = uniqueNumbers(sourcePots.flatMap((pot) => pot.winnerIds || []));
  if (winnerIds.length > 0 || pots.length > 0) {
    return winnerIds;
  }
  return uniqueNumbers(
    payouts.filter((payout) => payout.amount > 0).map((payout) => payout.playerId)
  );
};
var getPrimaryShowdownWinnerId = (pots = [], payouts = []) => {
  const winnerIds = getShowdownDisplayWinnerIds(pots, payouts);
  return winnerIds.length === 1 ? winnerIds[0] : null;
};
var getWinnerIdSetForHandResults = (pots = [], fallbackWinnerIds = []) => {
  const winnerIds = pots.length > 0 ? getShowdownDisplayWinnerIds(pots) : uniqueNumbers(fallbackWinnerIds);
  return new Set(winnerIds);
};

// src/app/services/potPayouts.ts
import pokersolver3 from "pokersolver";
function solveShowdownHand(player, communityCards) {
  const cards = [...player.cards, ...communityCards].map(({ rank, suit }) => `${rank === "10" ? "T" : rank}${suit[0]}`);
  return pokersolver3.Hand.solve(cards);
}
function allocateShowdownPots(layers, solvedHands, seatOrder) {
  const payouts = /* @__PURE__ */ new Map();
  const credit = (playerId, amount) => payouts.set(playerId, (payouts.get(playerId) || 0) + amount);
  const pots = inheritMatchedPotEligibility(layers, solvedHands.keys()).map((pot, index) => {
    if (pot.isUncalled) {
      credit(pot.eligiblePlayerIds[0], pot.amount);
      return { ...pot, winnerIds: [pot.eligiblePlayerIds[0]] };
    }
    if (pot.eligiblePlayerIds.length === 0) return { ...layers[index], winnerIds: [] };
    const hands = pot.eligiblePlayerIds.map((id) => solvedHands.get(id));
    const winners = pokersolver3.Hand.winners(hands);
    const winnerIds = pot.eligiblePlayerIds.filter((id) => winners.includes(solvedHands.get(id)));
    if (pot.amount > 0 && winnerIds.length > 0) {
      const ordered = [...winnerIds].sort((a, b) => seatOrder.indexOf(a) - seatOrder.indexOf(b));
      const share = Math.floor(pot.amount / ordered.length);
      const remainder = pot.amount - share * ordered.length;
      ordered.forEach((id, index2) => credit(id, share + Number(index2 < remainder)));
    }
    return { ...pot, winnerIds };
  });
  return { pots, payouts };
}

// src/app/services/showdownSettlement.ts
function computeShowdownSettlement(game) {
  if (game.getState() !== "showdown") return null;
  const snapshot = game.getSnapshot();
  const layers = game.getPotBreakdown();
  const totalPot = layers.reduce((sum, layer) => sum + layer.amount, 0);
  const activePlayers = game.getActiveInGamePlayers();
  const allInPlayerIds = activePlayers.filter((player) => player.chips === 0).map((player) => player.id);
  if (activePlayers.length <= 1) {
    const winnerId = activePlayers[0]?.id ?? null;
    const payouts2 = /* @__PURE__ */ new Map();
    const pots2 = layers.map((layer) => {
      const recipientId = layer.isUncalled ? layer.eligiblePlayerIds[0] : winnerId;
      if (recipientId === null || recipientId === void 0) return { ...layer, winnerIds: [] };
      payouts2.set(recipientId, (payouts2.get(recipientId) || 0) + layer.amount);
      return { ...layer, winnerIds: [recipientId] };
    });
    const handResults2 = winnerId === null ? [] : [{
      playerId: winnerId,
      handName: "Fold Win",
      rank: 0,
      isWinner: true,
      description: "All opponents folded"
    }];
    return {
      reason: "fold",
      totalPot,
      allInPlayerIds,
      payouts: toPayoutList(payouts2),
      pots: pots2,
      handResults: handResults2
    };
  }
  const solvedHands = /* @__PURE__ */ new Map();
  for (const player of activePlayers) {
    try {
      solvedHands.set(player.id, solveShowdownHand(player, snapshot.communityCards));
    } catch (error) {
      console.error("Failed to solve hand for player:", player.id, error);
    }
  }
  const { pots, payouts } = allocateShowdownPots(
    layers,
    solvedHands,
    snapshot.players.map((player) => player.id)
  );
  const fallbackWinnerIds = Array.from(payouts.entries()).filter(([, amount]) => amount > 0).map(([playerId]) => playerId);
  const winnerIdSet = getWinnerIdSetForHandResults(pots, fallbackWinnerIds);
  const handResults = activePlayers.map((player) => {
    const solved = solvedHands.get(player.id);
    return {
      playerId: player.id,
      handName: solved?.name || "Unknown",
      rank: solved?.rank || 0,
      description: solved?.descr || "Hand unavailable",
      isWinner: winnerIdSet.has(player.id)
    };
  });
  return {
    reason: "cards",
    totalPot,
    allInPlayerIds,
    payouts: toPayoutList(payouts),
    pots,
    handResults
  };
}
function toPayoutList(payouts) {
  return Array.from(payouts.entries()).map(([playerId, amount]) => ({ playerId, amount })).filter((payout) => payout.amount > 0);
}
function settleShowdownHand(game) {
  if (game.getState() !== "showdown" || game.getPot() <= 0) return;
  const settlement = computeShowdownSettlement(game);
  if (!settlement) return;
  game.settlePayouts(settlement.payouts);
}

// src/app/ai/learning/opponentMemory.ts
var MAX_OBSERVATIONS = 240;
var MAX_PRESSURE = 3;
var STREET_LABELS = {
  betting: "preflop",
  flop: "flop",
  turn: "turn",
  river: "river"
};
function opponentMemoryStreet(stage) {
  return STREET_LABELS[stage] ?? null;
}
function opponentMemoryPhase(street) {
  return street === "preflop" ? "preflop" : "postflop";
}
function usableMemoryPhases(stage) {
  const street = opponentMemoryStreet(stage);
  if (!street) return [];
  return street === "preflop" ? ["preflop", "postflop"] : ["postflop"];
}
function createPressureStats() {
  return {
    opportunities: 0,
    folds: 0,
    continues: 0,
    calls: 0,
    raises: 0,
    limitedContinues: 0,
    observations: []
  };
}
function createAggressionStats() {
  return {
    opportunities: 0,
    raises: 0,
    openingOpportunities: 0,
    openingRaises: 0,
    facingOpportunities: 0,
    facingRaises: 0,
    observations: []
  };
}
function createPhaseStats() {
  return {
    pressure: createPressureStats(),
    aggression: createAggressionStats()
  };
}
function clonePhaseStats(stats) {
  return {
    pressure: {
      ...stats.pressure,
      observations: stats.pressure.observations.map((observation) => ({ ...observation }))
    },
    aggression: {
      ...stats.aggression,
      observations: stats.aggression.observations.map((observation) => ({ ...observation }))
    }
  };
}
var OpponentMemory = class {
  constructor() {
    this.hands = 0;
    this.players = /* @__PURE__ */ new Map();
  }
  /** 重新开桌时清空全部记忆。 */
  reset() {
    this.players.clear();
    this.hands = 0;
  }
  /**
   * 记录一次真实公开行动。返回是否产生了观察样本。
   * 调用方必须先确认该行动已写入公开行动日志且仅执行一次。
   *
   * `playerId` 是牌桌参与者 id，可以为负数：联机的电脑玩家用 `-1`、`-2`…
   * 作为参与者 id，记忆键必须与牌桌 id 一致，搜索的模拟决策才能按同一个 id 反查。
   */
  record(event) {
    const street = opponentMemoryStreet(event.street);
    if (!street) return false;
    if (!Number.isSafeInteger(event.playerId)) return false;
    if (!Number.isSafeInteger(event.hand) || event.hand < 0) return false;
    if (!Number.isFinite(event.amountToCall) || event.amountToCall < 0) return false;
    if (!Number.isFinite(event.potBeforeAction) || event.potBeforeAction < 0) return false;
    if (!Number.isFinite(event.amount) || event.amount < 0) return false;
    if (!event.validActions.includes(event.action)) return false;
    const canRaise = event.validActions.includes("raise");
    const facingPressure = event.amountToCall > 0 && event.validActions.includes("call");
    if (!facingPressure && !canRaise) return false;
    const phase = this.ensurePlayer(event.playerId)[opponentMemoryPhase(street)];
    if (facingPressure) {
      const pressure = event.potBeforeAction > 0 ? Math.min(MAX_PRESSURE, event.amountToCall / event.potBeforeAction) : MAX_PRESSURE;
      const folded = event.action === "fold";
      const stats = phase.pressure;
      stats.opportunities += 1;
      if (folded) {
        stats.folds += 1;
      } else {
        stats.continues += 1;
        if (canRaise) {
          if (event.action === "raise") {
            stats.raises += 1;
          } else {
            stats.calls += 1;
          }
        } else {
          stats.limitedContinues += 1;
        }
      }
      stats.observations.push({
        hand: event.hand,
        street,
        pressure,
        folded,
        continuation: !folded && canRaise ? event.action === "raise" ? "raise" : "call" : null
      });
      if (stats.observations.length > MAX_OBSERVATIONS) {
        stats.observations.shift();
      }
    }
    if (canRaise) {
      const raised = event.action === "raise";
      const invested = (raised ? event.amount : 0) + (raised || event.action === "call" ? event.amountToCall : 0);
      const size = event.potBeforeAction > 0 ? invested / event.potBeforeAction : 0;
      const stats = phase.aggression;
      stats.opportunities += 1;
      if (raised) {
        stats.raises += 1;
      }
      if (facingPressure) {
        stats.facingOpportunities += 1;
        if (raised) stats.facingRaises += 1;
      } else {
        stats.openingOpportunities += 1;
        if (raised) stats.openingRaises += 1;
      }
      stats.observations.push({ hand: event.hand, street, size, raised, facingPressure });
      if (stats.observations.length > MAX_OBSERVATIONS) {
        stats.observations.shift();
      }
    }
    this.hands = Math.max(this.hands, event.hand);
    return true;
  }
  getPlayerStats(playerId) {
    const player = this.players.get(playerId);
    if (!player) return null;
    return {
      playerId: player.playerId,
      preflop: clonePhaseStats(player.preflop),
      postflop: clonePhaseStats(player.postflop)
    };
  }
  getSnapshot() {
    return {
      lastRecordedHand: this.hands,
      players: [...this.players.values()].sort((left, right) => left.playerId - right.playerId).map((player) => this.getPlayerStats(player.playerId))
    };
  }
  ensurePlayer(playerId) {
    const existing = this.players.get(playerId);
    if (existing) return existing;
    const created = {
      playerId,
      preflop: createPhaseStats(),
      postflop: createPhaseStats()
    };
    this.players.set(playerId, created);
    return created;
  }
};

// src/app/ai/talibus/memoryAdjustment.ts
var DEFAULT_OPPONENT_MEMORY_TUNING = {
  maxMassShift: 0.5,
  priorStrength: 6,
  pressureScale: 0.35,
  recencyHalfLifeHands: 10
};
var clamp2 = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
function recencyWeight(hand, currentHand, halfLifeHands) {
  const age = Math.max(0, currentHand - hand);
  return Math.pow(0.5, age / Math.max(1, halfLifeHands));
}
function evidenceStrength(weight, priorStrength) {
  const prior = Math.max(0, priorStrength);
  return weight <= 0 ? 0 : weight / (weight + prior);
}
function describeOpponentEvidence(memory, context, tuning = DEFAULT_OPPONENT_MEMORY_TUNING) {
  const player = memory.players.find((entry) => entry.playerId === context.playerId);
  if (!player) return null;
  const phase = player[context.phase];
  const fold = estimateFoldTendency(phase.pressure, context, tuning);
  const facingPressure = context.facingPressure ?? context.pressure > 0;
  const aggression = context.canRaise ? facingPressure ? estimateContinuationRaiseTendency(phase.pressure, context, tuning) : estimateAggressionTendency(phase.aggression, context.currentHand, tuning, false) : null;
  return fold || aggression ? { fold, aggression } : null;
}
function hasUsableOpponentMemoryEvidence(memory, context, tuning = DEFAULT_OPPONENT_MEMORY_TUNING) {
  const opponents = new Set(context.opponentIds);
  for (const player of memory.players) {
    if (player.playerId === context.searcherId || !opponents.has(player.playerId)) continue;
    for (const phase of context.phases) {
      const stats = player[phase];
      if (hasUsablePressureEvidence(stats.pressure.observations, context, tuning)) return true;
      const openingObservations = stats.aggression.observations.filter((observation) => !observation.facingPressure);
      if (reachesRecencyThreshold(openingObservations, context, tuning)) return true;
    }
  }
  return false;
}
function reachesRecencyThreshold(observations, context, tuning) {
  let weight = 0;
  for (const observation of observations) {
    if (observation.hand > context.currentHand) continue;
    weight += recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands);
    if (weight > 1e-9) return true;
  }
  return false;
}
function hasUsablePressureEvidence(observations, context, tuning) {
  const scale = Math.max(0.01, tuning.pressureScale);
  const threshold = 1e-9;
  const target = threshold * (1 - 1e-12);
  const samples = [];
  let total = 0;
  for (const observation of observations) {
    if (observation.hand > context.currentHand) continue;
    const weight = recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands);
    samples.push({ pressure: observation.pressure, weight });
    total += weight;
  }
  if (!samples.length) return false;
  if (total <= target) return false;
  for (const sample of samples) {
    if (sample.weight >= target) return true;
  }
  const weightAt = (pressure) => {
    let sum = 0;
    for (const sample of samples) {
      const distance = (sample.pressure - pressure) / scale;
      sum += sample.weight / (1 + distance * distance);
    }
    return sum;
  };
  const upperBound = (low, high) => {
    let sum = 0;
    for (const sample of samples) {
      const distance = sample.pressure < low ? (low - sample.pressure) / scale : sample.pressure > high ? (sample.pressure - high) / scale : 0;
      sum += sample.weight / (1 + distance * distance);
    }
    return sum;
  };
  const lowest = Math.min(...samples.map((sample) => sample.pressure));
  const highest = Math.max(...samples.map((sample) => sample.pressure));
  if (highest - lowest < 1e-12) return weightAt(lowest) >= target;
  const minWidth = 1e-12;
  const maxIntervals = 2e5;
  const stack = [{ low: lowest, high: highest }];
  let visited = 0;
  while (stack.length) {
    const interval = stack.pop();
    if (++visited > maxIntervals) return true;
    const middle = (interval.low + interval.high) / 2;
    if (weightAt(middle) >= target) return true;
    if (interval.high - interval.low <= minWidth) return true;
    if (upperBound(interval.low, interval.high) <= target) continue;
    stack.push({ low: interval.low, high: middle }, { low: middle, high: interval.high });
  }
  return false;
}
function estimateFoldTendency(stats, context, tuning = DEFAULT_OPPONENT_MEMORY_TUNING) {
  const scale = Math.max(0.01, tuning.pressureScale);
  let weight = 0;
  let foldWeight = 0;
  for (const observation of stats.observations) {
    if (observation.hand > context.currentHand) continue;
    const distance = (observation.pressure - context.pressure) / scale;
    const sampleWeight = recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands) / (1 + distance * distance);
    weight += sampleWeight;
    if (observation.folded) foldWeight += sampleWeight;
  }
  if (weight <= 1e-9) return null;
  return {
    rate: foldWeight / weight,
    samples: stats.observations.length,
    opportunities: stats.opportunities,
    weight,
    strength: evidenceStrength(weight, tuning.priorStrength)
  };
}
function estimateContinuationRaiseTendency(stats, context, tuning = DEFAULT_OPPONENT_MEMORY_TUNING) {
  const scale = Math.max(0.01, tuning.pressureScale);
  let weight = 0;
  let raiseWeight = 0;
  let samples = 0;
  for (const observation of stats.observations) {
    if (observation.continuation === null) continue;
    if (observation.hand > context.currentHand) continue;
    const distance = (observation.pressure - context.pressure) / scale;
    const sampleWeight = recencyWeight(observation.hand, context.currentHand, tuning.recencyHalfLifeHands) / (1 + distance * distance);
    weight += sampleWeight;
    if (observation.continuation === "raise") raiseWeight += sampleWeight;
    samples++;
  }
  if (weight <= 1e-9) return null;
  return {
    rate: raiseWeight / weight,
    samples,
    opportunities: stats.calls + stats.raises,
    weight,
    strength: evidenceStrength(weight, tuning.priorStrength)
  };
}
function estimateAggressionTendency(stats, currentHand, tuning = DEFAULT_OPPONENT_MEMORY_TUNING, facingPressure) {
  let weight = 0;
  let raiseWeight = 0;
  let samples = 0;
  for (const observation of stats.observations) {
    if (observation.hand > currentHand) continue;
    if (facingPressure !== void 0 && observation.facingPressure !== facingPressure) continue;
    const sampleWeight = recencyWeight(observation.hand, currentHand, tuning.recencyHalfLifeHands);
    weight += sampleWeight;
    if (observation.raised) raiseWeight += sampleWeight;
    samples++;
  }
  if (weight <= 1e-9) return null;
  const opportunities = facingPressure === void 0 ? stats.opportunities : facingPressure ? stats.facingOpportunities : stats.openingOpportunities;
  return {
    rate: raiseWeight / weight,
    samples,
    opportunities,
    weight,
    strength: evidenceStrength(weight, tuning.priorStrength)
  };
}
function adjustOpponentDistribution(distribution, memory, context, tuning = DEFAULT_OPPONENT_MEMORY_TUNING) {
  const evidence = describeOpponentEvidence(memory, context, tuning);
  if (!evidence) return distribution;
  const fold = evidence.fold;
  const aggression = evidence.aggression;
  const total = distribution.reduce((sum, entry) => sum + Math.max(0, entry.probability), 0);
  if (!(total > 1e-9)) return distribution;
  const sumMass = (predicate) => distribution.reduce((sum, entry) => predicate(entry) ? sum + entry.probability : sum, 0);
  const foldMass = sumMass((entry) => entry.action === "fold");
  const raiseMass = sumMass((entry) => entry.action === "raise");
  const continueMass = total - foldMass;
  let targetFoldMass = foldMass;
  if (fold && foldMass > 1e-9 && continueMass > 1e-9) {
    const shift = clamp2(
      (fold.rate - foldMass / total) * fold.strength,
      -tuning.maxMassShift,
      tuning.maxMassShift
    );
    targetFoldMass = clamp2(foldMass + shift * total, 0, total);
  }
  const remaining = total - targetFoldMass;
  let targetRaiseMass = continueMass > 1e-9 ? raiseMass / continueMass * remaining : 0;
  if (aggression && raiseMass > 1e-9 && continueMass - raiseMass > 1e-9 && remaining > 1e-9) {
    const baseRaiseShare = raiseMass / continueMass;
    const shift = clamp2(
      (aggression.rate - baseRaiseShare) * aggression.strength,
      -tuning.maxMassShift,
      tuning.maxMassShift
    );
    targetRaiseMass = clamp2(remaining * (baseRaiseShare + shift), 0, remaining);
  }
  const targetOtherMass = remaining - targetRaiseMass;
  const otherMass = continueMass - raiseMass;
  const scaleFold = foldMass > 1e-9 ? targetFoldMass / foldMass : 1;
  const scaleRaise = raiseMass > 1e-9 ? targetRaiseMass / raiseMass : 1;
  const scaleOther = otherMass > 1e-9 ? targetOtherMass / otherMass : 1;
  const adjusted = distribution.map((entry) => ({
    ...entry,
    probability: entry.probability * (entry.action === "fold" ? scaleFold : entry.action === "raise" ? scaleRaise : scaleOther)
  }));
  const adjustedTotal = adjusted.reduce((sum, entry) => sum + entry.probability, 0);
  return adjustedTotal > 1e-9 ? adjusted.map((entry) => ({ ...entry, probability: entry.probability / adjustedTotal })) : distribution;
}

// src/app/ai/talibus/seededRandom.ts
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = Math.imul(state, 1664525) + 1013904223 >>> 0;
    return state / 4294967296;
  };
}
function seedFrom(...values) {
  let hash = 2166136261 >>> 0;
  for (const value of values) {
    const normalized = Math.max(0, Math.floor(Number.isFinite(value) ? value : 0));
    for (let shift = 0; shift < 32; shift += 8) {
      hash ^= normalized >>> shift & 255;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  return hash >>> 0;
}
function drawSeed(random) {
  const value = random();
  const clamped = Number.isFinite(value) ? Math.min(1 - Number.EPSILON, Math.max(0, value)) : 0;
  return Math.floor(clamped * 4294967296) >>> 0;
}

// src/app/ai/talibus/search.ts
var DEFAULT_TALIBUS_PLUS_CONFIG = {
  rounds: 32,
  /** 仅约束搜索段；整次决策另含原模型调用（默认 3 秒超时）。 */
  timeLimitMs: 6e3,
  /** 单次模拟推理上限，避免某一轮卡死拖住整段搜索。 */
  inferenceTimeoutMs: 3e3,
  maxSimulationActions: 80,
  minSamples: 16,
  batchSize: 8,
  advantageThreshold: 2,
  batchWinRatio: 0.625,
  rangeMode: "jax"
};
var COLLISION_RETRIES2 = 12;
var ALL_COMBINATIONS = deck.flatMap((_, first) => deck.slice(first + 1).map((__, offset) => combination2(first, first + offset + 1)));
var cardIdByKey = new Map(deck.map((card, id) => [`${card.rank}:${card.suit}`, id]));
function cardId(card) {
  return cardIdByKey.get(`${card.rank}:${card.suit}`);
}
function cardFromId(id) {
  return { rank: deck[id].rank, suit: deck[id].suit };
}
function clampRoll(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999999, Math.max(0, value));
}
function clampRandom(random) {
  return clampRoll(random());
}
function hashDecisionInput(input) {
  let hash = 2166136261 >>> 0;
  const features = input.features;
  const words = new Uint32Array(features.buffer, features.byteOffset, features.length);
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    for (let shift = 0; shift < 32; shift += 8) {
      hash ^= word >>> shift & 255;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  const mask = input.actionMask;
  for (let index = 0; index < mask.length; index++) {
    hash ^= mask[index] > 0 ? 1 : 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}
function deterministicRollSource(worldSeed) {
  return {
    deterministic: true,
    roll: ({ round, playerId, inputKey }) => createSeededRandom(seedFrom(worldSeed, round, playerId, inputKey))()
  };
}
function legacyRollSource(random) {
  return {
    deterministic: false,
    roll: () => clampRandom(random)
  };
}
function drawUnused2(available, used, random) {
  let remaining = 0;
  for (const id of available) if (!used[id]) remaining++;
  if (remaining <= 0) throw new Error("\u641C\u7D22\u6CA1\u6709\u8DB3\u591F\u7684\u672A\u77E5\u724C");
  let index = Math.floor(clampRandom(random) * remaining);
  if (index >= remaining) index = remaining - 1;
  for (const id of available) {
    if (used[id]) continue;
    if (index-- === 0) {
      used[id] = 1;
      return id;
    }
  }
  throw new Error("\u641C\u7D22\u62BD\u724C\u5931\u8D25");
}
function drawWeighted2(combos, cumulative, random) {
  const total = cumulative[cumulative.length - 1];
  let target = clampRandom(random) * total;
  if (target >= total) target = Math.max(0, total - Number.EPSILON * total);
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const middle = low + high >>> 1;
    if (cumulative[middle] > target) high = middle;
    else low = middle + 1;
  }
  return combos[low];
}
function positionAllowance2(snapshot, player) {
  const seats = snapshot.publicHand?.seats ?? [];
  const dealerId = snapshot.players.find((seat) => seat.isDealer)?.id;
  const dealerIndex = seats.findIndex((seat) => seat.playerId === dealerId);
  const playerIndex = seats.findIndex((seat) => seat.playerId === player.id);
  if (dealerIndex < 0 || playerIndex < 0) return 0;
  const offset = (playerIndex - dealerIndex + seats.length) % seats.length;
  if (offset === 0) return 0.18;
  if (offset <= 2) return 0.02;
  if (offset === seats.length - 1) return 0.14;
  return offset === seats.length - 2 ? 0.07 : 0;
}
function activeOpponents(snapshot, playerId) {
  return snapshot.players.filter((player) => player.id !== playerId && player.inGame && player.isActive);
}
function futureDealCount(boardLength) {
  if (boardLength >= 5) return 0;
  if (boardLength === 4) return 2;
  if (boardLength === 3) return 4;
  if (boardLength === 0) return 8;
  return -1;
}
function makeCumulativeWeights2(combos, evidence, boards, position) {
  let total = 0;
  const cumulative = Float64Array.from(combos, (combo, index) => {
    total += rangeWeight(combo, index, evidence, boards, position);
    return total;
  });
  return Number.isFinite(total) && total > 0 ? cumulative : void 0;
}
function sampleTalibusWorld(args) {
  const { snapshot, playerId } = args;
  const random = args.seed === void 0 ? args.random : createSeededRandom(args.seed);
  if (!random) return null;
  const hero = snapshot.players.find((player) => player.id === playerId);
  const opponents = activeOpponents(snapshot, playerId);
  const board = snapshot.communityCards;
  const dealCount = futureDealCount(board.length);
  if (!hero || hero.cards.length !== 2 || dealCount < 0 || opponents.length > 5) return null;
  const knownIds = [...hero.cards, ...board].map(cardId);
  if (knownIds.some((id) => id === void 0) || new Set(knownIds).size !== knownIds.length) return null;
  const known = new Set(knownIds);
  const used = new Uint8Array(52);
  for (const id of known) used[id] = 1;
  const available = deck.flatMap((_, id) => used[id] ? [] : [id]);
  const useWeightedRanges = args.rangeMode !== "uniform";
  const actions = snapshot.publicHand?.actions;
  const evidence = useWeightedRanges && actions ? collectRangeEvidence(actions, Math.max(1, snapshot.blinds.big)) : void 0;
  const combos = evidence ? ALL_COMBINATIONS.filter(({ first, second }) => !known.has(first) && !known.has(second)) : [];
  const modeledStreets = new Set(
    opponents.flatMap((player) => evidence?.get(player.id)?.map((action) => action.stage) ?? [])
  );
  const boards = combos.length ? scoreBoardCombinations(combos, knownIds.slice(2), modeledStreets) : /* @__PURE__ */ new Map();
  const ranges = opponents.map((player) => {
    const playerEvidence = evidence?.get(player.id) ?? [];
    return combos.length && playerEvidence.length ? makeCumulativeWeights2(combos, playerEvidence, boards, positionAllowance2(snapshot, player)) : void 0;
  });
  const holeCards = /* @__PURE__ */ new Map();
  for (const [index, opponent] of opponents.entries()) {
    const cumulative = ranges[index];
    if (cumulative) {
      for (let attempt = 0; attempt < COLLISION_RETRIES2; attempt++) {
        const { first, second } = drawWeighted2(combos, cumulative, random);
        if (used[first] || used[second]) continue;
        used[first] = used[second] = 1;
        holeCards.set(opponent.id, [cardFromId(first), cardFromId(second)]);
        break;
      }
    }
    if (!holeCards.has(opponent.id)) {
      holeCards.set(opponent.id, [
        cardFromId(drawUnused2(available, used, random)),
        cardFromId(drawUnused2(available, used, random))
      ]);
    }
  }
  const dealOrder = [];
  let remainingBoard = board.length;
  while (remainingBoard < 5) {
    dealOrder.push(drawUnused2(available, used, random));
    const count = remainingBoard === 0 ? 3 : 1;
    for (let index = 0; index < count; index++) {
      dealOrder.push(drawUnused2(available, used, random));
    }
    remainingBoard += count;
  }
  const rest = available.filter((id) => !used[id]);
  return {
    holeCards,
    deck: [...dealOrder, ...rest].map(cardFromId)
  };
}
function validateWorld(world, snapshot, opponents, knownIds) {
  const used = new Set(knownIds);
  const holeCards = /* @__PURE__ */ new Map();
  for (const opponent of opponents) {
    const cards = world.holeCards.get(opponent.id);
    if (!cards || cards.length !== 2) return null;
    const ids = [];
    for (const card of cards) {
      const id = cardId(card);
      if (id === void 0 || used.has(id)) return null;
      used.add(id);
      ids.push(id);
    }
    holeCards.set(opponent.id, ids.map(cardFromId));
  }
  const needed = futureDealCount(snapshot.communityCards.length);
  if (needed < 0) return null;
  const deck2 = [];
  const deckIds = [];
  for (const card of world.deck) {
    const id = cardId(card);
    if (id === void 0 || used.has(id)) return null;
    used.add(id);
    deckIds.push(id);
    deck2.push(cardFromId(id));
  }
  if (deckIds.length < needed) return null;
  return { holeCards, deck: deck2 };
}
function publicSnapshotOf(snapshot, playerId) {
  return {
    ...snapshot,
    players: snapshot.players.map((player) => player.id === playerId ? { ...player, cards: player.cards.map((card) => ({ ...card })) } : { ...player, cards: [] }),
    communityCards: snapshot.communityCards.map((card) => ({ ...card })),
    blinds: { ...snapshot.blinds },
    ...snapshot.publicHand ? {
      publicHand: {
        startingStack: snapshot.publicHand.startingStack,
        seats: snapshot.publicHand.seats.map((seat) => ({ ...seat })),
        actions: snapshot.publicHand.actions.map((action) => ({ ...action }))
      }
    } : {}
  };
}
function chipsOf(game, playerId) {
  return game.getPlayers().find((player) => player.id === playerId)?.chips ?? Number.NaN;
}
function applyAction(game, playerId, choice) {
  switch (choice.action) {
    case "fold":
      return game.fold(playerId).success;
    case "check":
      return game.check(playerId).success;
    case "call":
      return game.call(playerId).success;
    case "raise":
      return game.raise(playerId, choice.amount).success;
    default:
      return false;
  }
}
function advanceAfterAction(game) {
  if (game.getState() === "showdown" || game.getState() === "waiting") return;
  if (game.isBettingRoundComplete()) game.nextState();
  else game.nextPlayer();
}
async function inferDistribution(encoded, infer, signal, deadline, inferenceTimeoutMs) {
  const startedAt = performance.now();
  const inferenceTimeout = typeof inferenceTimeoutMs === "number" && Number.isFinite(inferenceTimeoutMs) ? Math.max(1, inferenceTimeoutMs) : Number.POSITIVE_INFINITY;
  const inferenceDeadline = Math.min(deadline, startedAt + inferenceTimeout);
  if (signal?.aborted || startedAt >= inferenceDeadline) return { reason: "timeout" };
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  let timer;
  const expired = () => controller.signal.aborted || performance.now() >= inferenceDeadline;
  try {
    const interruption = signal || Number.isFinite(inferenceDeadline) ? new Promise((_, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
      if (Number.isFinite(inferenceDeadline)) {
        timer = setTimeout(cancel, Math.ceil(inferenceDeadline - startedAt));
      }
    }) : void 0;
    const inference = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return infer(encoded.input, controller.signal);
    });
    const output = await (interruption ? Promise.race([inference, interruption]) : inference);
    if (expired()) return { reason: "timeout" };
    return getTalibusDistribution(output, encoded.actions) ?? { reason: "decision-error" };
  } catch {
    return { reason: expired() ? "timeout" : "decision-error" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}
function pickDistributionAction(distribution, roll) {
  let remaining = clampRoll(roll);
  for (const candidate of distribution) {
    remaining -= candidate.probability;
    if (remaining < 0) return { action: candidate.action, amount: candidate.amount };
  }
  const last = distribution[distribution.length - 1];
  return { action: last.action, amount: last.amount };
}
function adjustForOpponentMemory(game, distribution, playerId, validActions, memory) {
  const street = opponentMemoryStreet(game.getState());
  if (!street) return distribution;
  const snapshot = game.getSnapshot();
  const player = snapshot.players.find((candidate) => candidate.id === playerId);
  if (!player) return distribution;
  const amountToCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
  const phase = opponentMemoryPhase(street);
  const context = {
    playerId,
    phase,
    pressure: snapshot.pot > 0 ? amountToCall / snapshot.pot : 0,
    canRaise: validActions.includes("raise"),
    // 主动下注与面对下注是两种机会：按当前是否面对下注选取对应口径，
    // 避免零压力场景拿「面对下注且只跟注」的样本（审查意见 P2）。
    facingPressure: amountToCall > 0,
    currentHand: memory.currentHand
  };
  const evidence = describeOpponentEvidence(memory.memory, context, memory.tuning);
  if (!evidence) return distribution;
  const adjusted = adjustOpponentDistribution(distribution, memory.memory, context, memory.tuning);
  const shifted = adjusted.some(
    (entry, index) => Math.abs(entry.probability - distribution[index].probability) > 1e-12
  );
  if (!shifted) return distribution;
  memory.usage.adjustments += 1;
  memory.usage.shifted += 1;
  memory.usage.opponents.add(playerId);
  const reference = (stat, estimate) => {
    if (!estimate) return;
    const key = `${playerId}:${phase}:${stat}`;
    const existing = memory.usage.references.get(key);
    if (!existing || estimate.samples > existing.samples) {
      memory.usage.references.set(key, {
        playerId,
        phase,
        stat,
        rate: estimate.rate,
        samples: estimate.samples,
        opportunities: estimate.opportunities,
        strength: estimate.strength
      });
    }
  };
  reference("fold", evidence.fold);
  reference("aggression", evidence.aggression);
  return adjusted;
}
async function playToSettlement(game, infer, sampling, signal, config, deadline, memory) {
  let steps = 0;
  while (game.getState() !== "showdown") {
    if (game.getState() === "waiting") return { ok: false, reason: "unsupported-state" };
    if (performance.now() >= deadline) return { ok: false, reason: "timeout" };
    if (signal?.aborted) return { ok: false, reason: "timeout" };
    if (game.isBettingRoundComplete()) {
      game.nextState();
      continue;
    }
    const current = game.getCurrentPlayer();
    if (!current) return { ok: false, reason: "unsupported-state" };
    const validActions = game.getValidActions(current.id);
    if (!validActions.length) return { ok: false, reason: "engine-rejected" };
    const encoded = encodeTalibusDecision(
      publicSnapshotOf(game.getSnapshot(), current.id),
      current.id,
      validActions
    );
    if (!encoded || encoded.actions.size === 0) return { ok: false, reason: "decision-error" };
    const distribution = await inferDistribution(encoded, infer, signal, deadline, config.inferenceTimeoutMs);
    if ("reason" in distribution) return { ok: false, reason: distribution.reason };
    const adjusted = memory && current.id !== memory.searcherId ? adjustForOpponentMemory(game, distribution, current.id, validActions, memory) : distribution;
    const inputKey = hashDecisionInput(encoded.input);
    const roll = sampling.source.roll({
      round: sampling.round,
      step: steps,
      playerId: current.id,
      inputKey
    });
    sampling.onDecisionSample?.({ round: sampling.round, step: steps, playerId: current.id, inputKey, roll });
    const choice = pickDistributionAction(adjusted, roll);
    if (!applyAction(game, current.id, choice)) return { ok: false, reason: "engine-rejected" };
    advanceAfterAction(game);
    steps++;
    if (steps > config.maxSimulationActions) return { ok: false, reason: "decision-error" };
  }
  return { ok: true };
}
function mean(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
async function searchTalibusAction(args) {
  const startedAt = performance.now();
  const config = { ...DEFAULT_TALIBUS_PLUS_CONFIG, ...args.config };
  const deadline = config.timeLimitMs === void 0 ? Number.POSITIVE_INFINITY : startedAt + Math.max(0, config.timeLimitMs);
  const deadlineReached = () => args.signal?.aborted || performance.now() >= deadline;
  const original = { ...args.original };
  const memory = args.opponentMemory && typeof args.currentHand === "number" ? {
    searcherId: args.playerId,
    memory: args.opponentMemory,
    currentHand: args.currentHand,
    tuning: { ...DEFAULT_OPPONENT_MEMORY_TUNING, ...args.memoryTuning },
    usage: {
      adjustments: 0,
      shifted: 0,
      opponents: /* @__PURE__ */ new Set(),
      references: /* @__PURE__ */ new Map()
    }
  } : void 0;
  const finish = (status, reason, action = original, samples2 = 0, candidates2) => {
    const finishedAt = performance.now();
    if (args.signal?.aborted || finishedAt >= deadline) {
      status = "skipped";
      reason = "timeout";
      action = original;
    }
    return {
      status,
      ...reason ? { reason } : {},
      action: { ...action },
      original: { ...original },
      changed: action.action !== original.action || action.amount !== original.amount,
      samples: samples2,
      durationMs: finishedAt - startedAt,
      ...candidates2 ? { candidates: candidates2 } : {},
      ...memory ? {
        memory: {
          adjustments: memory.usage.adjustments,
          shifted: memory.usage.shifted,
          opponents: [...memory.usage.opponents].sort((left, right) => left - right),
          references: [...memory.usage.references.values()].sort(
            (left, right) => left.playerId - right.playerId || left.phase.localeCompare(right.phase) || left.stat.localeCompare(right.stat)
          )
        }
      } : {}
    };
  };
  const actor = args.snapshot.players.find((player) => player.id === args.playerId);
  if (!actor || actor.cards.length !== 2 || args.snapshot.currentPlayerIndex >= args.snapshot.players.length || args.snapshot.players[args.snapshot.currentPlayerIndex]?.id !== args.playerId || !["betting", "flop", "turn", "river"].includes(args.snapshot.state)) {
    return finish("skipped", "unsupported-state");
  }
  if (deadlineReached()) {
    return finish("skipped", "timeout");
  }
  const visible = publicSnapshotOf(args.snapshot, args.playerId);
  const encoded = encodeTalibusDecision(visible, args.playerId, args.validActions);
  if (!encoded || encoded.actions.size === 0) return finish("skipped", "unsupported-state");
  const candidates = [];
  for (const action of encoded.actions.values()) {
    if (candidates.some((candidate) => candidate.action === action.action && candidate.amount === action.amount)) {
      continue;
    }
    candidates.push({ action: action.action, amount: action.amount });
  }
  const originalIndex = candidates.findIndex((candidate) => candidate.action === original.action && candidate.amount === original.amount);
  if (originalIndex < 0) return finish("skipped", "unsupported-state");
  const opponents = activeOpponents(args.snapshot, args.playerId);
  const knownIds = [...actor.cards, ...args.snapshot.communityCards].map(cardId);
  if (knownIds.some((id) => id === void 0) || new Set(knownIds).size !== knownIds.length || futureDealCount(args.snapshot.communityCards.length) < 0) {
    return finish("skipped", "unsupported-state");
  }
  let base;
  try {
    base = GameStateManager.fromSnapshot(visible);
  } catch {
    return finish("failed", "decision-error");
  }
  const profits = candidates.map(() => []);
  let completed = 0;
  let failure = null;
  let timedOut = false;
  const rollSource = args.worldSeed === void 0 ? legacyRollSource(args.random) : deterministicRollSource(args.worldSeed);
  for (let round = 0; round < Math.max(0, config.rounds); round++) {
    if (deadlineReached()) {
      timedOut = true;
      break;
    }
    const context = {
      round,
      snapshot: visible,
      playerId: args.playerId,
      knownCards: knownIds.map((id) => cardFromId(id)),
      opponentIds: opponents.map((player) => player.id)
    };
    let world;
    try {
      world = args.sampleWorld ? args.sampleWorld(context) : args.worldSeed === void 0 ? sampleTalibusWorld({
        snapshot: visible,
        playerId: args.playerId,
        random: args.random,
        rangeMode: config.rangeMode
      }) : sampleTalibusWorld({
        snapshot: visible,
        playerId: args.playerId,
        seed: seedFrom(args.worldSeed, round, args.playerId),
        rangeMode: config.rangeMode
      });
      if (world) args.onWorld?.(round, world);
    } catch {
      failure = "decision-error";
      break;
    }
    if (!world) {
      failure = "unsupported-state";
      break;
    }
    const validated = validateWorld(world, visible, opponents, knownIds);
    if (!validated) {
      failure = "unsupported-state";
      break;
    }
    const roundProfits = [];
    let roundComplete = true;
    try {
      for (const candidate of candidates) {
        if (deadlineReached()) {
          timedOut = true;
          roundComplete = false;
          break;
        }
        const simulation = base.createSimulationCopy({
          holeCards: new Map([
            [args.playerId, actor.cards],
            ...validated.holeCards
          ]),
          deck: validated.deck
        });
        const decisionChips = chipsOf(simulation, args.playerId);
        if (!applyAction(simulation, args.playerId, candidate)) {
          failure = "engine-rejected";
          roundComplete = false;
          break;
        }
        advanceAfterAction(simulation);
        const outcome = await playToSettlement(
          simulation,
          args.infer,
          { round, source: rollSource, onDecisionSample: args.onDecisionSample },
          args.signal,
          config,
          deadline,
          memory
        );
        if (!outcome.ok) {
          if (outcome.reason === "timeout") timedOut = true;
          else failure = outcome.reason;
          roundComplete = false;
          break;
        }
        settleShowdownHand(simulation);
        const gain = chipsOf(simulation, args.playerId) - decisionChips;
        if (!Number.isFinite(gain)) {
          failure = "decision-error";
          roundComplete = false;
          break;
        }
        roundProfits.push(gain);
      }
    } catch {
      failure = "decision-error";
      roundComplete = false;
    }
    if (!roundComplete) break;
    if (deadlineReached()) {
      timedOut = true;
      break;
    }
    for (const [index, gain] of roundProfits.entries()) profits[index].push(gain);
    completed++;
  }
  const samples = completed;
  const summaries = candidates.map((candidate, index) => ({
    action: candidate.action,
    amount: candidate.amount,
    averageProfit: mean(profits[index]),
    samples: profits[index].length
  }));
  const summariesOrUndefined = samples > 0 ? summaries : void 0;
  if (timedOut || deadlineReached()) {
    return finish("skipped", "timeout", original, samples, summariesOrUndefined);
  }
  if (failure === "unsupported-state") return finish("skipped", "unsupported-state", original, samples);
  if (failure) return finish("failed", failure, original, samples, summariesOrUndefined);
  if (samples < config.minSamples) {
    return finish("skipped", "insufficient-samples", original, samples, summariesOrUndefined);
  }
  const averages = summaries.map((summary) => summary.averageProfit);
  let bestIndex = 0;
  for (let index = 1; index < averages.length; index++) {
    if (averages[index] > averages[bestIndex]) bestIndex = index;
  }
  const advantage = averages[bestIndex] - averages[originalIndex];
  let changed = false;
  if (bestIndex !== originalIndex && advantage > config.advantageThreshold) {
    const batchSize = Math.max(1, Math.floor(config.batchSize));
    const batches = Math.floor(samples / batchSize);
    let winningBatches = 0;
    for (let batch = 0; batch < batches; batch++) {
      const start = batch * batchSize;
      const end = start + batchSize;
      if (mean(profits[bestIndex].slice(start, end)) > mean(profits[originalIndex].slice(start, end))) {
        winningBatches++;
      }
    }
    const ratio = batches > 0 ? winningBatches / batches : 0;
    changed = ratio >= config.batchWinRatio;
  }
  return finish(changed ? "changed" : "kept", void 0, changed ? candidates[bestIndex] : original, samples, summaries);
}

// src/app/ai/engine/botAction.ts
function safeBotAction(validActions) {
  if (validActions.includes("check")) return "check";
  return validActions.includes("call") ? "call" : "fold";
}
function tryBotDecision(decide) {
  try {
    return decide();
  } catch {
    return null;
  }
}
function applyTalibusAction(proposed, validActions, execute, decideJax, startedAt) {
  if (proposed && execute(proposed.action, proposed.amount)) return proposed;
  const rejectedSearch = proposed?.search && {
    ...proposed.search,
    status: "failed",
    reason: "engine-rejected",
    changed: false
  };
  const searchMetadata = rejectedSearch ? { search: rejectedSearch } : {};
  if (proposed?.source === "talibus" && proposed.search?.changed) {
    const original = proposed.search.original;
    if ((original.action !== proposed.action || original.amount !== proposed.amount) && execute(original.action, original.amount)) {
      return {
        ...proposed,
        action: original.action,
        amount: original.amount,
        ...searchMetadata
      };
    }
  }
  if (proposed?.source === "talibus") {
    const jax = tryBotDecision(decideJax);
    if (jax && execute(jax.action, jax.amount)) {
      return {
        action: jax.action,
        amount: jax.amount,
        source: "jax-fallback",
        reason: "engine-rejected",
        durationMs: performance.now() - startedAt,
        ...searchMetadata,
        insights: jax.insights,
        reasoning: jax.reasoning,
        confidence: jax.confidence
      };
    }
  }
  const action = safeBotAction(validActions);
  if (!execute(action, 0)) return void 0;
  const reason = !proposed ? "decision-error" : proposed.source === "talibus" ? "engine-rejected" : proposed.reason;
  return { action, amount: 0, source: "safe-fallback", reason, durationMs: performance.now() - startedAt, ...searchMetadata };
}

// src/app/ai/engine/AIDecisionService.ts
var DEFAULT_TALIBUS_INFERENCE_TIMEOUT_MS = 3e3;
var DEFAULT_SUGGESTION_TOTAL_TIMEOUT_MS = 6e3;
var AIDecisionService = class _AIDecisionService {
  constructor(config = defaultConfig, humanPlayerId = 0, options = {}) {
    this.options = options;
    this.mapper = new AIStateMapper();
    this.opponentModel = new OpponentModel();
    this.profileId = "simple";
    this.manager = new AIManager(config);
    this.humanPlayerId = humanPlayerId;
    this.baseStyle = this.buildStyleProfile(config);
  }
  static fromProfile(profileId, humanPlayerId = 0, options = {}) {
    const profile = getAIProfile(profileId);
    const service = new _AIDecisionService(profile.config, humanPlayerId, options);
    service.setProfile(profile.id);
    return service;
  }
  setProfile(profileId) {
    const normalized = normalizeProfileId(profileId);
    const profile = getAIProfile(normalized);
    this.profileId = normalized;
    this.manager.setProfile(profile);
    this.baseStyle = { ...profile.style };
  }
  getProfileId() {
    return this.profileId;
  }
  /** A Talibus table configures this service with Jax for fallback decisions. */
  async decideBotAction(snapshot, playerId, validActions, options) {
    options.signal?.throwIfAborted();
    const startedAt = performance.now();
    const elapsed = () => performance.now() - startedAt;
    const fallback = (reason) => {
      const jax = tryBotDecision(() => this.decideAction(snapshot, playerId, validActions));
      return jax ? {
        action: jax.action,
        amount: jax.amount,
        source: "jax-fallback",
        reason,
        durationMs: elapsed(),
        insights: jax.insights,
        reasoning: jax.reasoning,
        confidence: jax.confidence
      } : { action: safeBotAction(validActions), amount: 0, source: "safe-fallback", reason, durationMs: elapsed() };
    };
    const inferred = await this.inferTalibusDistribution(snapshot, playerId, validActions, options);
    if ("reason" in inferred) return fallback(inferred.reason);
    const { distribution } = inferred;
    let roll = (options.random ?? Math.random)();
    for (const candidate of distribution) {
      roll -= candidate.probability;
      if (roll < 0) {
        return { action: candidate.action, amount: candidate.amount, source: "talibus", distribution, durationMs: elapsed() };
      }
    }
    const { action, amount } = distribution[distribution.length - 1];
    return { action, amount, source: "talibus", distribution, durationMs: elapsed() };
  }
  /**
   * Talibus+：先走原模型决策，只有模型可用时才在同一局面上做多街搜索。
   * 搜索失败、超时、样本不足或无法还原时，原动作与分布保持不变。
   */
  async decideTalibusPlusAction(snapshot, playerId, validActions, options) {
    options.signal?.throwIfAborted();
    const startedAt = performance.now();
    const original = await this.decideBotAction(snapshot, playerId, validActions, options);
    if (original.source !== "talibus" || !options.infer) return original;
    if (options.signal?.aborted) return original;
    const originalChoice = { action: original.action, amount: original.amount };
    let result;
    try {
      result = await searchTalibusAction({
        snapshot,
        playerId,
        validActions,
        original: originalChoice,
        infer: options.infer,
        // 搜索的动作抽样用独立随机流：原模型的动作 roll 不消耗它，
        // 配对复核才能从同一种子从头复现同一次搜索的抽样输入。
        random: options.searchRandom ?? options.random ?? Math.random,
        signal: options.signal,
        config: options.search,
        sampleWorld: options.sampleWorld,
        opponentMemory: options.opponentMemory,
        currentHand: options.currentHand,
        memoryTuning: options.memoryTuning,
        worldSeed: options.worldSeed
      });
    } catch {
      result = {
        status: "failed",
        reason: "decision-error",
        action: originalChoice,
        original: originalChoice,
        changed: false,
        samples: 0,
        durationMs: performance.now() - startedAt
      };
    }
    const search = this.buildTalibusSearchMetadata(result);
    const durationMs = performance.now() - startedAt;
    if (result.changed && !this.isLegalSearchChoice(result.action, snapshot, playerId, validActions)) {
      return {
        ...original,
        durationMs,
        search: { ...search, status: "failed", reason: "engine-rejected", changed: false }
      };
    }
    if (!result.changed) return { ...original, durationMs, search };
    return {
      ...original,
      action: result.action.action,
      amount: result.action.amount,
      durationMs,
      search
    };
  }
  buildTalibusSearchMetadata(result) {
    return {
      status: result.status,
      reason: result.reason,
      original: result.original,
      samples: result.samples,
      changed: result.changed,
      durationMs: result.durationMs,
      candidates: result.candidates?.map((candidate) => ({
        action: candidate.action,
        amount: candidate.amount,
        averageProfit: candidate.averageProfit,
        samples: candidate.samples
      })),
      memory: result.memory
    };
  }
  isLegalSearchChoice(choice, snapshot, playerId, validActions) {
    if (!validActions.includes(choice.action)) return false;
    const player = snapshot.players.find((candidate) => candidate.id === playerId);
    if (!player) return false;
    if (choice.action !== "raise") return choice.amount === 0;
    const maxRaise = Math.max(0, player.chips - (snapshot.currentBet - player.chipsInPot));
    const minRaise = Math.min(snapshot.lastRaiseSize || snapshot.blinds.big, maxRaise);
    return choice.amount >= minRaise && choice.amount <= maxRaise;
  }
  /** Read-only suggestion: returns the model's most likely legal action without executing it. */
  async decideSuggestionAction(snapshot, playerId, validActions, options) {
    options.signal?.throwIfAborted();
    const startedAt = performance.now();
    const elapsed = () => performance.now() - startedAt;
    const totalBudgetMs = options.totalTimeoutMs ?? DEFAULT_SUGGESTION_TOTAL_TIMEOUT_MS;
    const deadline = Number.isFinite(totalBudgetMs) ? startedAt + Math.max(0, totalBudgetMs) : Number.POSITIVE_INFINITY;
    const inferenceBudgetMs = options.timeoutMs ?? DEFAULT_TALIBUS_INFERENCE_TIMEOUT_MS;
    const inferenceDeadline = Number.isFinite(inferenceBudgetMs) ? Math.min(deadline, startedAt + Math.max(0, inferenceBudgetMs)) : deadline;
    const fallback = (reason) => {
      const jax = tryBotDecision(() => this.decideAction(snapshot, playerId, validActions, options.random));
      return jax ? { action: jax.action, amount: jax.amount, confidence: jax.confidence, source: "jax-fallback", reason, durationMs: elapsed() } : { action: safeBotAction(validActions), amount: 0, confidence: 0, source: "safe-fallback", reason, durationMs: elapsed() };
    };
    if (performance.now() >= inferenceDeadline) return fallback("timeout");
    const inferred = await this.inferTalibusDistribution(snapshot, playerId, validActions, {
      ...options,
      // 推理不得吃掉搜索的份额：自身上限与剩余总预算取小。
      timeoutMs: Math.max(0, inferenceDeadline - performance.now())
    });
    if (performance.now() >= inferenceDeadline) return fallback("timeout");
    if ("reason" in inferred) return fallback(inferred.reason);
    const { distribution } = inferred;
    const best = distribution.reduce((chosen, candidate) => candidate.probability > chosen.probability ? candidate : chosen);
    const suggestion = {
      action: best.action,
      amount: best.amount,
      confidence: best.probability,
      source: "talibus",
      distribution,
      durationMs: elapsed()
    };
    if (!options.withSearch || !options.infer) return suggestion;
    options.signal?.throwIfAborted();
    return this.searchSuggestionAction(snapshot, playerId, validActions, suggestion, options, startedAt, deadline);
  }
  /**
   * Xhigh 档建议的只读搜索。
   *
   * 与出牌搜索共用同一套搜索实现，但**不传对手记忆**（建议不读取记忆），
   * 且不改写牌桌状态：结果只用来在模型 argmax 之上比较一次。
   *
   * 搜索段的时限被压到「总预算减去推理已用时间」：推理慢就少搜，
   * 剩余额度不够起一轮时直接按超时跳过，绝不越过总截止时间。
   */
  async searchSuggestionAction(snapshot, playerId, validActions, suggestion, options, startedAt, deadline) {
    const originalChoice = { action: suggestion.action, amount: suggestion.amount };
    const remainingMs = Math.max(0, deadline - performance.now());
    if (remainingMs <= 0) {
      return {
        ...suggestion,
        durationMs: performance.now() - startedAt,
        search: {
          status: "skipped",
          reason: "timeout",
          original: originalChoice,
          samples: 0,
          changed: false,
          durationMs: 0
        }
      };
    }
    let result;
    try {
      result = await searchTalibusAction({
        snapshot,
        playerId,
        validActions,
        original: originalChoice,
        infer: options.infer,
        random: options.searchRandom ?? options.random ?? Math.random,
        signal: options.signal,
        // 搜索段取「剩余总预算」与「调用方配置的搜索上限」两者较小值：
        // 既不能让推理慢把搜索拖过总预算，也不能让总预算把调用方设的更紧上限放宽。
        config: {
          ...options.search,
          timeLimitMs: options.search?.timeLimitMs === void 0 ? remainingMs : Math.min(remainingMs, options.search.timeLimitMs)
        },
        sampleWorld: options.sampleWorld,
        worldSeed: options.worldSeed
      });
    } catch {
      result = {
        status: "failed",
        reason: "decision-error",
        action: originalChoice,
        original: originalChoice,
        changed: false,
        samples: 0,
        durationMs: performance.now() - startedAt
      };
    }
    const search = this.buildTalibusSearchMetadata(result);
    const durationMs = performance.now() - startedAt;
    if (result.changed && !this.isLegalSearchChoice(result.action, snapshot, playerId, validActions)) {
      return {
        ...suggestion,
        durationMs,
        search: { ...search, status: "failed", reason: "engine-rejected", changed: false }
      };
    }
    if (!result.changed) return { ...suggestion, durationMs, search };
    return {
      ...suggestion,
      action: result.action.action,
      amount: result.action.amount,
      durationMs,
      search
    };
  }
  async inferTalibusDistribution(snapshot, playerId, validActions, options) {
    const encoded = encodeTalibusDecision(snapshot, playerId, validActions);
    if (!encoded) return { reason: "unsupported-state" };
    if (encoded.actions.size === 0) return { reason: "invalid-output" };
    if (!options.infer) return { reason: "model-unavailable" };
    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener("abort", cancel, { once: true });
    let timer;
    let output;
    try {
      const timeoutMs = options.timeoutMs ?? 3e3;
      const deadline = Number.isFinite(timeoutMs) ? new Promise((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
        timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
      }) : void 0;
      const inference = options.infer(encoded.input, controller.signal);
      output = await (deadline ? Promise.race([inference, deadline]) : inference);
      options.signal?.throwIfAborted();
    } catch {
      options.signal?.throwIfAborted();
      return { reason: controller.signal.aborted ? "timeout" : "model-unavailable" };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
    const distribution = getTalibusDistribution(output, encoded.actions);
    return distribution ? { distribution } : { reason: "invalid-output" };
  }
  /**
   * 规则策略决策（Low/Medium 出牌与建议、以及所有档位的模型回退）。
   *
   * @param random 抽样随机流（权益模拟 + 动作采样）。缺省用 `Math.random`；
   *               AI 建议传入自己的一条，避免规则估值与回退消耗牌局发牌与 Bot 抽样共用的全局随机数。
   */
  decideAction(snapshot, playerId, validActions, random = Math.random) {
    const adaptiveStyle = this.opponentModel.getAdaptiveStyle(
      this.baseStyle,
      playerId,
      snapshot.players.filter((player) => player.inGame && player.isActive).map((player) => player.id)
    );
    this.manager.setStyleProfile(adaptiveStyle);
    const fallbackManagerInsights = this.createFallbackManagerInsights(validActions);
    const mergedInsights = this.composeInsights(adaptiveStyle, fallbackManagerInsights);
    const aiState = this.mapper.mapSnapshot(snapshot, this.humanPlayerId, playerId);
    const aiPlayer = aiState.players.find((player) => player.id === playerId);
    if (!aiPlayer) {
      return { action: "check", amount: 0, confidence: 0, reasoning: "Missing player state.", insights: mergedInsights };
    }
    const hero = snapshot.players.find((player) => player.id === playerId);
    const estimate = hero && this.profileId === "jax" && this.options.jaxEquity !== "legacy" ? { ...estimateJaxEquity(snapshot, hero, validActions, random), validActions } : void 0;
    const raw = this.manager.chooseAction(aiPlayer, aiState, estimate, random);
    if (estimate && this.options.onJaxRangeDecision) {
      try {
        this.options.onJaxRangeDecision({ ...estimate.diagnostics });
      } catch {
        console.warn("[Jax] Could not report a range estimate");
      }
    }
    const decisionInsights = this.composeInsights(adaptiveStyle, raw.insights ?? fallbackManagerInsights);
    const distribution = decisionInsights.strategy.distribution;
    const validWeight = validActions.reduce((sum, action) => sum + (distribution[action] || 0), 0);
    decisionInsights.strategy.validActions = [...validActions];
    decisionInsights.strategy.distribution = Object.fromEntries(validActions.map((action) => [
      action,
      validWeight > 0 ? (distribution[action] || 0) / validWeight : 1 / validActions.length
    ]));
    return this.normalizeDecision(raw, snapshot, playerId, validActions, decisionInsights);
  }
  beginHand(snapshot) {
    this.opponentModel.beginHand(snapshot.players.map((player) => player.id));
  }
  recordAction(snapshot, playerId, action) {
    const player = snapshot.players.find((item) => item.id === playerId);
    if (!player) {
      return;
    }
    const amountToCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
    this.opponentModel.recordAction(playerId, snapshot.state, action, amountToCall);
  }
  resetLearning() {
    this.opponentModel.reset();
  }
  normalizeDecision(raw, snapshot, playerId, validActions, insights) {
    const player = snapshot.players.find((item) => item.id === playerId);
    if (!player) {
      return { action: "check", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    const callAmount = Math.max(0, snapshot.currentBet - player.chipsInPot);
    const supportsRaise = validActions.includes("raise") || validActions.includes("bet");
    const supportsCall = validActions.includes("call");
    const supportsCheck = validActions.includes("check");
    const supportsFold = validActions.includes("fold");
    if (raw.action === "raise" || raw.action === "bet") {
      if (!supportsRaise) {
        return this.fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw, insights);
      }
      const minRaise = Math.max(1, snapshot.lastRaiseSize || snapshot.blinds.big);
      const maxRaise = Math.max(0, player.chips - callAmount);
      const requestedRaise = Math.max(minRaise, Math.floor(raw.amount || minRaise));
      const raiseAmount = Math.min(requestedRaise, maxRaise);
      if (raiseAmount > 0) {
        return {
          action: "raise",
          amount: raiseAmount,
          confidence: raw.confidence,
          reasoning: raw.reasoning,
          insights
        };
      }
    }
    if (raw.action === "call" && supportsCall) {
      return { action: "call", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    if (raw.action === "check" && supportsCheck) {
      return { action: "check", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    if (raw.action === "fold" && supportsFold) {
      return { action: "fold", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    return this.fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw, insights);
  }
  fallbackForUnavailableAction(supportsCall, supportsCheck, supportsFold, raw, insights) {
    if (supportsCall) {
      return { action: "call", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    if (supportsCheck) {
      return { action: "check", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    if (supportsFold) {
      return { action: "fold", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
    }
    return { action: "check", amount: 0, confidence: raw.confidence, reasoning: raw.reasoning, insights };
  }
  composeInsights(adaptiveStyle, managerInsights) {
    const baseStyle = this.toStyleSnapshot(this.baseStyle);
    const adaptive = this.toStyleSnapshot(adaptiveStyle);
    const styleDelta = this.toStyleDeltaSnapshot({
      aggression: adaptive.aggression - baseStyle.aggression,
      bluffRate: adaptive.bluffRate - baseStyle.bluffRate,
      semiBluffRate: adaptive.semiBluffRate - baseStyle.semiBluffRate,
      looseFactor: adaptive.looseFactor - baseStyle.looseFactor,
      betSizing: adaptive.betSizing - baseStyle.betSizing
    });
    return {
      profileId: this.profileId,
      baseStyle,
      adaptiveStyle: adaptive,
      styleDelta,
      context: { ...managerInsights.context },
      strategy: {
        distribution: { ...managerInsights.strategy.distribution },
        validActions: [...managerInsights.strategy.validActions],
        rules: { ...managerInsights.strategy.rules }
      }
    };
  }
  toStyleSnapshot(style) {
    return {
      aggression: this.clamp(style.aggression),
      bluffRate: this.clamp(style.bluffRate),
      semiBluffRate: this.clamp(style.semiBluffRate),
      looseFactor: this.clamp(style.looseFactor),
      betSizing: this.clamp(style.betSizing)
    };
  }
  toStyleDeltaSnapshot(style) {
    return {
      aggression: this.clampDelta(style.aggression),
      bluffRate: this.clampDelta(style.bluffRate),
      semiBluffRate: this.clampDelta(style.semiBluffRate),
      looseFactor: this.clampDelta(style.looseFactor),
      betSizing: this.clampDelta(style.betSizing)
    };
  }
  createFallbackManagerInsights(validActions) {
    const normalizedActions = validActions.length > 0 ? validActions : ["check"];
    const actionWeight = normalizedActions.length > 0 ? 1 / normalizedActions.length : 0;
    const distribution = {};
    for (const action of normalizedActions) {
      distribution[action] = actionWeight;
    }
    return {
      context: {
        equity: 0,
        potOdds: 0,
        spr: 0,
        boardTexture: "dry",
        handCategory: "air"
      },
      strategy: {
        distribution,
        validActions: [...normalizedActions],
        rules: { ...getAIProfile(this.profileId).rules }
      }
    };
  }
  clamp(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
  }
  clampDelta(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(-1, value));
  }
  buildStyleProfile(config) {
    return {
      aggression: config.aggression,
      bluffRate: config.bluffRate,
      semiBluffRate: 0.2,
      looseFactor: 0.1,
      betSizing: 0.6
    };
  }
};

// src/app/ai/learning/publicActionMemory.ts
function recordPublicAction(memory, args) {
  const street = opponentMemoryStreet(args.street ?? args.snapshot.state);
  const player = args.snapshot.players.find((candidate) => candidate.id === args.playerId);
  if (!street || !player) return false;
  const actionsBefore = args.snapshot.publicHand?.actions.length ?? 0;
  const publicActions = args.publicActions ?? [];
  if (publicActions.length !== actionsBefore + 1) return false;
  const executed = publicActions[publicActions.length - 1];
  return memory.record({
    playerId: args.playerId,
    hand: args.hand,
    street: args.street ?? args.snapshot.state,
    action: executed.action,
    amountToCall: Math.max(0, args.snapshot.currentBet - player.chipsInPot),
    potBeforeAction: args.snapshot.pot,
    amount: executed.amount,
    validActions: [...args.validActions]
  });
}

// src/app/ai/talibus/memorySeatPolicy.ts
function isMemoryTier(tier) {
  return tier === "max";
}
function memorySearchContext(snapshot, currentHand) {
  return { opponentMemory: snapshot, currentHand };
}

// server/pokerHub.ts
var createPokerHub = (options = {}) => {
  const rooms = /* @__PURE__ */ new Map();
  const connections = /* @__PURE__ */ new Map();
  const reportTalibusDecision = options.onTalibusDecision ?? ((event) => console.info("[Talibus]", JSON.stringify(event)));
  let nextConnectionId = 1;
  let nextHandNumber = 1;
  let nextMembershipId = 1;
  const DEFAULT_SEAT_COUNT = 3;
  const DEFAULT_BOT_COUNT = 1;
  const MAX_SEAT_COUNT = 6;
  const NEXT_HAND_DELAY_MS = 1e4;
  const now = options.now ?? (() => Date.now());
  const hostGraceMs = Number.isFinite(options.hostGraceMs) && options.hostGraceMs > 0 ? options.hostGraceMs : 0;
  const isHostGraceEnabled = hostGraceMs > 0;
  const createHostGraceState = () => isHostGraceEnabled ? {
    graceMs: hostGraceMs,
    isPaused: false,
    pausedAt: null,
    deadline: null,
    timer: null,
    pendingStageTransitionMs: null,
    pendingNextHandMs: null
  } : null;
  const deferToEventLoop = (task) => {
    setTimeout(task, 0);
  };
  const REQUEST_ID_MEMORY = 512;
  const send = (connection, payload) => {
    if (!connection.transport.isOpen()) return;
    connection.transport.send(JSON.stringify(payload));
  };
  const sendError = (connection, message) => {
    send(connection, { type: "error", message });
  };
  const broadcastRoom = (room, payload) => {
    for (const connection of room.connections.values()) {
      send(connection, payload);
    }
  };
  const generateRoomCode = () => {
    const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 5; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  };
  const generateSessionId = () => {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const normalizeSeatCount = (value) => {
    const raw = Number.isFinite(value) ? Math.floor(value) : DEFAULT_SEAT_COUNT;
    return Math.min(MAX_SEAT_COUNT, Math.max(2, raw));
  };
  const normalizeBotCount = (seatCount, value) => {
    const raw = Number.isFinite(value) ? Math.floor(value) : DEFAULT_BOT_COUNT;
    return Math.min(seatCount - 1, Math.max(0, raw));
  };
  const getRoomSeatAssignments = (room) => {
    const humanIds = room.joinOrder;
    const players = [];
    let seatIndex = 0;
    for (const id of humanIds) {
      const connection = room.connections.get(id);
      players.push({
        id,
        name: connection?.name ?? room.seatNames.get(id) ?? `Player ${id}`,
        isAI: false,
        seatIndex,
        isDisconnected: connection === void 0
      });
      seatIndex += 1;
    }
    for (let i = 0; i < room.botCount && seatIndex < room.seatCount; i += 1) {
      players.push({
        id: -1e3 - i,
        name: `Bot ${i + 1}`,
        isAI: true,
        seatIndex,
        botProfile: room.botProfiles[i]
      });
      seatIndex += 1;
    }
    return players;
  };
  const getBotSlotForPlayer = (room, playerId) => room.botPlayerIds.indexOf(playerId);
  const getBotProfileForPlayer = (room, playerId) => {
    const slotIndex = getBotSlotForPlayer(room, playerId);
    return slotIndex >= 0 ? room.botProfiles[slotIndex] ?? "low" : "low";
  };
  const buildRoomState = (room) => {
    const players = room.game ? Array.from(room.seatIndexByPlayerId.entries()).filter(([id]) => !room.departedPlayerIds.has(id)).map(([playerId, seatIndex]) => {
      const isAI = room.botPlayerIds.includes(playerId);
      const connection = room.connections.get(playerId);
      const name = connection?.name ?? room.seatNames.get(playerId) ?? (isAI ? `Bot ${room.botPlayerIds.indexOf(playerId) + 1}` : `Player ${playerId}`);
      return {
        id: playerId,
        name,
        isAI,
        seatIndex,
        botProfile: isAI ? getBotProfileForPlayer(room, playerId) : void 0,
        isDisconnected: isAI ? void 0 : room.sittingOutPlayerIds.has(playerId)
      };
    }) : getRoomSeatAssignments(room);
    return {
      type: "room_state",
      code: room.code,
      hostId: room.hostId,
      seatCount: room.seatCount,
      botCount: room.botCount,
      botProfiles: [...room.botProfiles],
      players,
      awaitingHost: room.hostGrace?.isPaused === true,
      awaitingHostDeadline: room.hostGrace?.deadline ?? null
    };
  };
  const hasExpectedRoster = (room) => {
    if (!room.game) return false;
    const seatedIds = room.joinOrder;
    const existingIds = new Set(room.game.getPlayers().filter((player) => !room.departedPlayerIds.has(player.id)).map((player) => player.id));
    return existingIds.size === seatedIds.length + room.botCount && seatedIds.every((id) => existingIds.has(id)) && room.botPlayerIds.length === room.botCount && room.botPlayerIds.every((id) => existingIds.has(id));
  };
  const getHandStartAvailability = (room) => {
    if (!room.game || !hasExpectedRoster(room)) {
      return { canStartHand: false, startHandBlockedReason: "\u672C\u684C\u53C2\u4E0E\u540D\u5355\u5DF2\u53D8\u5316\uFF0C\u8BF7\u8FD4\u56DE\u5927\u5385\u91CD\u65B0\u5EFA\u623F\uFF1B\u5DF2\u6709\u7ED3\u7B97\u4E0E\u7B79\u7801\u4FDD\u6301\u4E0D\u53D8\u3002" };
    }
    return room.game.getHandStartAvailability(room.departedPlayerIds, room.sittingOutPlayerIds);
  };
  const mapStage = (stage) => {
    const mapping = {
      waiting: "idle",
      betting: "pre-flop",
      flop: "flop",
      turn: "turn",
      river: "river",
      showdown: "showdown"
    };
    return mapping[stage] || "idle";
  };
  const resolveShowdownIfNeeded = (room, snapshot) => {
    if (snapshot.state !== "showdown" || !room.game) {
      return;
    }
    if (room.resolvedShowdownHandNumber === room.handNumber && room.showdownSummary) {
      return;
    }
    const potBreakdown = room.game.getPotBreakdown();
    const totalPot = potBreakdown.reduce((sum, pot) => sum + pot.amount, 0);
    const activePlayers = snapshot.players.filter((player) => player.inGame && player.isActive);
    const allInPlayerIds = activePlayers.filter((player) => player.chips === 0).map((player) => player.id);
    if (activePlayers.length <= 1) {
      const payouts2 = /* @__PURE__ */ new Map();
      const potResults2 = [];
      let handResults2 = [];
      const winnerId = activePlayers[0]?.id ?? null;
      for (const pot of potBreakdown) {
        const recipientId = pot.isUncalled ? pot.eligiblePlayerIds[0] : winnerId;
        if (recipientId !== null) {
          potResults2.push({ ...pot, winnerIds: [recipientId] });
          payouts2.set(recipientId, (payouts2.get(recipientId) || 0) + pot.amount);
        } else {
          potResults2.push({ ...pot, winnerIds: [] });
        }
      }
      if (winnerId !== null) {
        handResults2 = [{
          playerId: winnerId,
          handName: "Fold Win",
          rank: 0,
          isWinner: true,
          description: "All opponents folded"
        }];
      }
      const summary2 = commitShowdown(room, "fold", totalPot, allInPlayerIds, payouts2, potResults2, handResults2);
      room.showdownSummary = summary2;
      return;
    }
    const solvedHands = /* @__PURE__ */ new Map();
    for (const player of activePlayers) {
      try {
        solvedHands.set(player.id, solveShowdownHand(player, snapshot.communityCards));
      } catch (error) {
        console.error("Failed to solve hand for player:", player.id, error);
      }
    }
    const seatOrder = snapshot.players.map((player) => player.id);
    const { pots: potResults, payouts } = allocateShowdownPots(potBreakdown, solvedHands, seatOrder);
    const fallbackWinnerIds = Array.from(payouts.entries()).filter(([, amount]) => amount > 0).map(([playerId]) => playerId);
    const winnerIdSet = getWinnerIdSetForHandResults(potResults, fallbackWinnerIds);
    for (const id of winnerIdSet) room.publicHandPlayerIds.add(id);
    const handResults = activePlayers.map((player) => {
      const solved = solvedHands.get(player.id);
      return {
        playerId: player.id,
        handName: solved?.name || "Unknown",
        rank: solved?.rank || 0,
        description: solved?.descr || "Hand unavailable",
        isWinner: winnerIdSet.has(player.id)
      };
    });
    const summary = commitShowdown(room, "cards", totalPot, allInPlayerIds, payouts, potResults, handResults);
    room.showdownSummary = summary;
  };
  const commitShowdown = (room, reason, totalPot, allInPlayerIds, payoutsMap, pots, handResults) => {
    const payouts = Array.from(payoutsMap.entries()).map(([playerId, amount]) => ({ playerId, amount })).filter((payout) => payout.amount > 0);
    room.game?.settlePayouts(payouts);
    room.resolvedShowdownHandNumber = room.handNumber;
    return {
      reason,
      totalPot,
      allInPlayerIds,
      payouts,
      pots,
      handResults
    };
  };
  const canTableOwnHand = (room, player) => room.showdownSummary !== null && !!player && !player.isAI && player.cards.length === 2;
  const buildGameStateForPlayer = (room, viewerId) => {
    if (!room.game) {
      return null;
    }
    const snapshot = room.game.getSnapshot();
    const actions = snapshot.publicHand?.actions;
    const lastAction = actions?.[actions.length - 1];
    const canSeeHand = (id) => id === viewerId || room.publicHandPlayerIds.has(id);
    const viewer = snapshot.players.find((player) => player.id === viewerId);
    const amountToCall = Math.max(0, (snapshot.currentBet || 0) - (viewer?.chipsInPot || 0));
    const activePlayers = snapshot.players.filter((player) => player.inGame && player.isActive);
    const showdownWinnerId = snapshot.state === "showdown" ? getPrimaryShowdownWinnerId(room.showdownSummary?.pots || [], room.showdownSummary?.payouts || []) ?? (activePlayers.length === 1 ? activePlayers[0].id : null) : null;
    const showdownReason = snapshot.state !== "showdown" ? null : room.showdownSummary?.reason ?? (showdownWinnerId !== null ? "fold" : "cards");
    const canHumanAct = (() => {
      if (room.hostGrace?.isPaused) return false;
      if (room.pendingStageTransition || room.game?.isBettingRoundComplete()) {
        return false;
      }
      if (!viewer || snapshot.state === "waiting" || snapshot.state === "showdown") {
        return false;
      }
      const currentPlayer2 = snapshot.players[snapshot.currentPlayerIndex];
      if (!currentPlayer2 || currentPlayer2.id !== viewerId || !currentPlayer2.inGame || !currentPlayer2.isActive) {
        return false;
      }
      return room.game?.getValidActions(viewerId).length > 0;
    })();
    const humanValidActions = canHumanAct ? (() => {
      const actions2 = room.game?.getValidActions(viewerId) ?? [];
      return actions2.includes("fold") ? actions2 : [...actions2, "fold"];
    })() : [];
    const players = snapshot.players.map((player) => {
      const seatIndex = room.seatIndexByPlayerId.get(player.id) ?? 0;
      const isDeparted = room.departedPlayerIds.has(player.id);
      const isDisconnected = room.sittingOutPlayerIds.has(player.id);
      return {
        id: player.id,
        name: player.name,
        chips: player.chips,
        cards: canSeeHand(player.id) ? player.cards : [],
        isActive: player.inGame && player.isActive,
        isSittingOut: !isDeparted && !isDisconnected && player.chips <= 0 && (!player.inGame || snapshot.state === "waiting" || snapshot.state === "showdown"),
        isDeparted,
        isDisconnected,
        chipsInPot: player.chipsInPot,
        isDealer: player.isDealer || false,
        isAI: player.isAI ?? false,
        position: player.position || `Seat ${seatIndex + 1}`,
        seatIndex,
        botProfile: player.isAI ? getBotProfileForPlayer(room, player.id) : void 0
      };
    });
    const currentPlayer = snapshot.players[snapshot.currentPlayerIndex];
    const summary = room.showdownSummary;
    const showdownSummary = summary?.reason === "cards" ? {
      ...summary,
      handResults: summary.handResults.filter((hand) => canSeeHand(hand.playerId))
    } : summary;
    return {
      ...getHandStartAvailability(room),
      handNumber: room.handNumber,
      // 暂停期间下一手倒计时冻结，不向客户端公布任何截止时刻。
      nextHandDeadline: room.hostGrace?.isPaused ? null : room.pendingNextHand?.deadline ?? null,
      canShowHand: canTableOwnHand(room, viewer) && !room.publicHandPlayerIds.has(viewerId),
      stage: mapStage(snapshot.state),
      players,
      communityCards: snapshot.communityCards,
      pot: snapshot.pot,
      currentBet: snapshot.currentBet,
      lastRaiseSize: snapshot.lastRaiseSize,
      currentPlayerIndex: snapshot.currentPlayerIndex,
      currentPlayerId: currentPlayer?.id ?? null,
      actionIndex: actions?.length ?? 0,
      lastContribution: lastAction && lastAction.amount > 0 ? { playerId: lastAction.playerId, amount: lastAction.amount } : void 0,
      amountToCall,
      blinds: snapshot.blinds,
      potBreakdown: room.game.getPotBreakdown(),
      showdownSummary,
      canHumanAct,
      humanValidActions,
      botProfiles: [...room.botProfiles],
      showdownWinnerId,
      showdownReason,
      awaitingHost: room.hostGrace?.isPaused === true,
      awaitingHostDeadline: room.hostGrace?.deadline ?? null
    };
  };
  const isHandBettingComplete = (game, livePlayers = game.getActiveInGamePlayers()) => (game.getState() === "river" || livePlayers.filter((player) => player.chips > 0).length <= 1) && game.isBettingRoundComplete();
  const revealAllInHandsIfBettingFinished = (room, game) => {
    const livePlayers = game.getActiveInGamePlayers();
    if (livePlayers.length < 2 || !livePlayers.some((player) => player.chips === 0)) return;
    if (!isHandBettingComplete(game, livePlayers)) return;
    for (const player of livePlayers) room.publicHandPlayerIds.add(player.id);
  };
  const broadcastGameState = (room) => {
    const serverTime = now();
    for (const connection of room.connections.values()) {
      const state = buildGameStateForPlayer(room, connection.id);
      if (!state) continue;
      const payload = {
        type: "game_state",
        code: room.code,
        seatCount: room.seatCount,
        botCount: room.botCount,
        botProfiles: [...room.botProfiles],
        serverTime,
        state
      };
      send(connection, payload);
    }
  };
  const clearNextHandCountdown = (room) => {
    if (room.pendingNextHand) {
      clearTimeout(room.pendingNextHand.timer);
      room.pendingNextHand = null;
    }
  };
  const scheduleNextHandCountdown = (room, delayMs) => {
    const handNumber = room.handNumber;
    const deadline = now() + delayMs;
    const timer = setTimeout(() => {
      if (room.pendingNextHand?.timer !== timer || room.handNumber !== handNumber) return;
      room.pendingNextHand = null;
      if (!getHandStartAvailability(room).canStartHand) {
        broadcastGameState(room);
        return;
      }
      handleStartGame(room);
    }, delayMs);
    room.pendingNextHand = { deadline, timer };
  };
  const syncNextHandCountdown = (room) => {
    if (!getHandStartAvailability(room).canStartHand) {
      clearNextHandCountdown(room);
      return;
    }
    if (room.pendingNextHand) return;
    if (room.hostGrace?.isPaused) return;
    scheduleNextHandCountdown(room, NEXT_HAND_DELAY_MS);
  };
  const publishHandProgress = (room) => {
    const game = room.game;
    if (!game) return;
    const stage = game.getState();
    if (stage === "showdown") {
      resolveShowdownIfNeeded(room, game.getSnapshot());
      syncNextHandCountdown(room);
    } else if (stage !== "waiting") {
      revealAllInHandsIfBettingFinished(room, game);
    }
    broadcastGameState(room);
  };
  const clearPendingStageTransition = (room) => {
    if (room.pendingStageTransition) {
      clearTimeout(room.pendingStageTransition);
      room.pendingStageTransition = null;
    }
    room.pendingStageTransitionAt = null;
  };
  const clearPendingBotTurn = (room) => {
    room.pendingBotTurn?.abort();
    room.pendingBotTurn = null;
  };
  const pauseRoomForHostGrace = (room) => {
    const grace = room.hostGrace;
    if (!grace || grace.isPaused) return;
    grace.isPaused = true;
    grace.pausedAt = now();
    grace.deadline = grace.pausedAt + grace.graceMs;
    if (room.pendingStageTransition) {
      const remaining = Math.max(0, (room.pendingStageTransitionAt ?? grace.pausedAt) - grace.pausedAt);
      grace.pendingStageTransitionMs = remaining;
      clearTimeout(room.pendingStageTransition);
      room.pendingStageTransition = null;
      room.pendingStageTransitionAt = null;
    }
    if (room.pendingNextHand) {
      grace.pendingNextHandMs = Math.max(0, room.pendingNextHand.deadline - grace.pausedAt);
      clearTimeout(room.pendingNextHand.timer);
      room.pendingNextHand = null;
    }
    clearPendingBotTurn(room);
  };
  const resumeRoomFromHostGrace = (room) => {
    const grace = room.hostGrace;
    if (!grace || !grace.isPaused) return;
    const pendingStage = grace.pendingStageTransitionMs;
    const pendingNextHand = grace.pendingNextHandMs;
    grace.isPaused = false;
    grace.pausedAt = null;
    grace.deadline = null;
    grace.pendingStageTransitionMs = null;
    grace.pendingNextHandMs = null;
    applyDeferredLeaves(room);
    if (pendingNextHand !== null) {
      scheduleNextHandCountdown(room, pendingNextHand);
      return;
    }
    if (pendingStage !== null) {
      scheduleStageTransition(room, pendingStage);
      return;
    }
    autoPlayFromCurrentTurn(room);
  };
  const applyDeferredLeaves = (room) => {
    const pending = room.deferredLeavePlayerIds;
    room.deferredLeavePlayerIds = [];
    for (const playerId of pending) {
      if (!room.game) return;
      if (room.game.getState() === "waiting" || room.game.getState() === "showdown") {
        publishHandProgress(room);
        continue;
      }
      applyLeaveToCurrentHand(room, playerId);
    }
  };
  const clearHostGrace = (room) => {
    const grace = room.hostGrace;
    if (!grace) return;
    if (grace.timer) {
      clearTimeout(grace.timer);
      grace.timer = null;
    }
    grace.isPaused = false;
    grace.pausedAt = null;
    grace.deadline = null;
    grace.pendingStageTransitionMs = null;
    grace.pendingNextHandMs = null;
    room.deferredLeavePlayerIds = [];
  };
  const expireHostGrace = (room) => {
    const grace = room.hostGrace;
    if (!grace) return;
    grace.timer = null;
    closeRoom(room, "\u623F\u4E3B\u8D85\u8FC7 120 \u79D2\u6CA1\u6709\u56DE\u5230\u724C\u684C\uFF0C\u672C\u684C\u5DF2\u7ED3\u675F\u3002\u8BF7\u7528\u623F\u4E3B\u7684\u65B0\u623F\u95F4\u53F7\u6216\u65B0\u94FE\u63A5\u52A0\u5165\u65B0\u684C\u3002", "host_timeout");
  };
  const endRoomWithReason = (room, reason, message) => {
    clearHostGrace(room);
    closeRoom(room, message, reason);
  };
  const finalizeHandIfSinglePlayerRemaining = (room) => {
    if (!room.game) return false;
    const state = room.game.getState();
    if (state === "waiting" || state === "showdown") {
      return false;
    }
    if (room.game.getActiveInGamePlayers().length > 1) {
      return false;
    }
    clearPendingStageTransition(room);
    clearPendingBotTurn(room);
    room.game.forceShowdown();
    return true;
  };
  const runBotAction = (room, playerId) => {
    const service = room.aiDecisionService;
    if (!room.game || !service) return false;
    const player = room.game.getPlayers().find((p) => p.id === playerId);
    if (!player || !player.inGame || !player.isActive) {
      return true;
    }
    const snapshot = room.game.getSnapshot();
    const validActions = room.game.getValidActions(playerId);
    if (validActions.length === 0) {
      return true;
    }
    const botProfile = getBotProfileForPlayer(room, playerId);
    service.setProfile(getRuleProfileId(botProfile));
    const botDecision = options.decideBotAction?.(snapshot, playerId, validActions) ?? tryBotDecision(() => service.decideAction(snapshot, playerId, validActions));
    if (botDecision && executeAction(room, playerId, botDecision.action, botDecision.amount ?? 0)) return true;
    return executeAction(room, playerId, safeBotAction(validActions), 0);
  };
  const executeAction = (room, playerId, action, amount) => {
    if (!room.game) return false;
    let result;
    const snapshot = room.game.getSnapshot();
    const validActions = room.game.getValidActions(playerId);
    switch (action) {
      case "fold":
        result = room.game.fold(playerId);
        break;
      case "check":
        result = room.game.check(playerId);
        break;
      case "call":
        result = room.game.call(playerId);
        break;
      case "raise":
        result = room.game.raise(playerId, amount);
        break;
      default:
        return false;
    }
    if (result?.success) {
      room.aiDecisionService?.recordAction(snapshot, playerId, action);
      recordOpponentMemory(room, snapshot, validActions, playerId);
    }
    return !!result?.success;
  };
  const recordOpponentMemory = (room, snapshot, validActions, playerId) => {
    recordPublicAction(room.opponentMemory, {
      snapshot,
      publicActions: room.game?.getSnapshot().publicHand?.actions,
      validActions,
      playerId,
      hand: room.memoryHandNumber
    });
  };
  const scheduleStageTransition = (room, delayMs) => {
    room.pendingStageTransitionAt = now() + delayMs;
    room.pendingStageTransition = setTimeout(() => {
      room.pendingStageTransition = null;
      room.pendingStageTransitionAt = null;
      if (!room.game) return;
      if (finalizeHandIfSinglePlayerRemaining(room)) {
        publishHandProgress(room);
        return;
      }
      room.game.nextState();
      publishHandProgress(room);
      autoPlayFromCurrentTurn(room);
    }, delayMs);
  };
  const scheduleNextState = (room) => {
    if (!room.game) return;
    if (finalizeHandIfSinglePlayerRemaining(room)) {
      publishHandProgress(room);
      return;
    }
    const state = room.game.getState();
    if (state === "waiting" || state === "showdown") {
      return;
    }
    if (room.pendingStageTransition) {
      return;
    }
    if (room.hostGrace?.isPaused) return;
    scheduleStageTransition(room, options.stageTransitionDelayMs ?? 600);
  };
  const advanceAfterBotAction = (room, game) => {
    publishHandProgress(room);
    if (game.isBettingRoundComplete()) {
      scheduleNextState(room);
      return false;
    }
    game.nextPlayer();
    broadcastGameState(room);
    return true;
  };
  const scheduleJaxTurn = (room, game, playerId) => {
    if (room.pendingBotTurn) return;
    const turn = new AbortController();
    room.pendingBotTurn = turn;
    const { handNumber } = room;
    deferToEventLoop(() => {
      if (room.pendingBotTurn !== turn) return;
      room.pendingBotTurn = null;
      if (rooms.get(room.code) !== room || room.game !== game || room.handNumber !== handNumber || game.getCurrentPlayer()?.id !== playerId || game.isBettingRoundComplete()) return;
      if (runBotAction(room, playerId) && advanceAfterBotAction(room, game)) autoPlayFromCurrentTurn(room);
    });
  };
  const runTalibusTurn = async (room, game, playerId, validActions) => {
    const service = room.aiDecisionService;
    if (!service || room.pendingBotTurn) return;
    const turn = new AbortController();
    room.pendingBotTurn = turn;
    const { handNumber } = room;
    const memoryHand = room.memoryHandNumber;
    service.setProfile("jax");
    const state = game.getSnapshot();
    const snapshot = {
      ...state,
      players: state.players.map((player) => player.id === playerId ? player : { ...player, cards: [] })
    };
    const startedAt = performance.now();
    const botProfile = getBotProfileForPlayer(room, playerId);
    const hasSearch = tierHasSearch(botProfile);
    const memorySnapshot = isMemoryTier(botProfile) ? room.opponentMemory.getSnapshot() : null;
    const memoryEvidence = memorySnapshot !== null && hasUsableOpponentMemoryEvidence(memorySnapshot, {
      searcherId: playerId,
      phases: usableMemoryPhases(state.state),
      currentHand: memoryHand,
      opponentIds: state.players.filter((player) => player.id !== playerId && player.inGame && player.isActive && player.chips > 0).map((player) => player.id)
    });
    let turnSeed;
    const decide = async () => {
      if (!hasSearch) {
        return service.decideBotAction(snapshot, playerId, validActions, {
          infer: options.infer,
          ...options.talibus,
          signal: turn.signal
        });
      }
      try {
        turnSeed = drawSeed(options.talibus?.random ?? Math.random);
      } catch (error) {
        if (!turn.signal.aborted) console.error("Talibus turn seed failed:", error);
        turnSeed = void 0;
      }
      if (turnSeed === void 0) return null;
      return service.decideTalibusPlusAction(snapshot, playerId, validActions, {
        infer: options.infer,
        ...options.talibus,
        search: options.talibusSearch,
        signal: turn.signal,
        worldSeed: turnSeed,
        searchRandom: createSeededRandom(turnSeed),
        ...memorySnapshot && memoryEvidence ? memorySearchContext(memorySnapshot, memoryHand) : {}
      });
    };
    const decision = await decide().catch(() => null);
    if (room.pendingBotTurn !== turn || rooms.get(room.code) !== room || room.game !== game || room.handNumber !== handNumber || game.getState() !== snapshot.state || game.getCurrentPlayer()?.id !== playerId || game.isBettingRoundComplete()) return;
    room.pendingBotTurn = null;
    const applied = applyTalibusAction(
      decision,
      validActions,
      (action2, amount2) => executeAction(room, playerId, action2, amount2),
      () => service.decideAction(snapshot, playerId, validActions),
      startedAt
    );
    if (!applied) return;
    const { action, amount, durationMs } = applied;
    const context = { roomCode: room.code, handNumber, playerId, action, amount, durationMs };
    try {
      reportTalibusDecision(applied.source === "talibus" ? { ...context, source: applied.source } : { ...context, source: applied.source, reason: applied.reason });
    } catch {
      console.warn("[Talibus] Could not report an applied decision");
    }
    if (advanceAfterBotAction(room, game)) autoPlayFromCurrentTurn(room);
  };
  const autoPlayFromCurrentTurn = (room) => {
    if (!room.game) return;
    const state = room.game.getState();
    if (state === "waiting" || state === "showdown") {
      return;
    }
    if (finalizeHandIfSinglePlayerRemaining(room)) {
      publishHandProgress(room);
      return;
    }
    let autoActionCount = 0;
    const maxAutoActionsPerTurn = 24;
    while (autoActionCount < maxAutoActionsPerTurn) {
      if (!room.game) return;
      if (finalizeHandIfSinglePlayerRemaining(room)) {
        publishHandProgress(room);
        return;
      }
      if (room.game.isBettingRoundComplete()) {
        scheduleNextState(room);
        return;
      }
      const currentPlayer = room.game.getCurrentPlayer();
      if (!currentPlayer) {
        return;
      }
      if (!currentPlayer.isAI) {
        return;
      }
      const botProfile = getBotProfileForPlayer(room, currentPlayer.id);
      if (tierUsesModel(botProfile) && !options.decideBotAction) {
        const validActions = room.game.getValidActions(currentPlayer.id);
        if (validActions.length > 0) {
          void runTalibusTurn(room, room.game, currentPlayer.id, validActions).catch(() => {
            console.error("[Talibus] Could not advance the bot turn");
          });
          return;
        }
      }
      if (botProfile === "medium" && !options.decideBotAction) {
        scheduleJaxTurn(room, room.game, currentPlayer.id);
        return;
      }
      if (!runBotAction(room, currentPlayer.id)) {
        return;
      }
      if (!advanceAfterBotAction(room, room.game)) return;
      autoActionCount += 1;
    }
  };
  const handleStartGame = (room) => {
    if (room.hostGrace?.isPaused) {
      throw new Error("\u623F\u4E3B\u6682\u65F6\u4E0D\u5728\u524D\u53F0\uFF0C\u724C\u684C\u5DF2\u6682\u505C\uFF1B\u8BF7\u7B49\u5F85\u623F\u4E3B\u6062\u590D\u3002");
    }
    const humanIds = room.joinOrder;
    const maxHumans = room.seatCount - room.botCount;
    if (humanIds.length > maxHumans) {
      throw new Error("Room is full for current seat/bot settings.");
    }
    if (!room.game) {
      if (humanIds.length + room.botCount < 2) {
        throw new Error("Need at least 2 players (including bots) to start.");
      }
      const eligibleHumans = humanIds.filter(
        (id, index) => !room.sittingOutPlayerIds.has(id) && (options.initialChips?.[index] ?? 1e3) > 0
      ).length;
      const eligibleBots = room.botProfiles.filter(
        (_, index) => (options.initialChips?.[humanIds.length + index] ?? 1e3) > 0
      ).length;
      if (eligibleHumans + eligibleBots < 2) {
        throw new Error("\u81F3\u5C11\u4E24\u540D\u6709\u7B79\u7801\u7684\u5728\u7EBF\u73A9\u5BB6\u6216\u7535\u8111\u73A9\u5BB6\u624D\u80FD\u5F00\u59CB\u3002");
      }
    }
    if (room.game && room.game.getState() !== "waiting" && room.game.getState() !== "showdown") {
      throw new Error("\u5F53\u524D\u624B\u724C\u5C1A\u672A\u7ED3\u675F\uFF0C\u8BF7\u7B49\u5F85\u7ED3\u7B97\u3002");
    }
    clearPendingStageTransition(room);
    if (room.game) {
      const snapshot = room.game.getSnapshot();
      if (snapshot.state === "showdown") {
        resolveShowdownIfNeeded(room, snapshot);
      }
      const availability = getHandStartAvailability(room);
      if (!availability.canStartHand) throw new Error(availability.startHandBlockedReason);
    }
    clearNextHandCountdown(room);
    clearPendingBotTurn(room);
    room.handNumber = nextHandNumber++;
    room.memoryHandNumber += 1;
    const decisionOptions = { onJaxRangeDecision: options.onJaxRangeDecision };
    room.resolvedShowdownHandNumber = -1;
    room.showdownSummary = null;
    room.publicHandPlayerIds.clear();
    if (room.game) {
      for (const id of humanIds) {
        const connection = room.connections.get(id);
        if (!connection) continue;
        const player = room.game.getPlayers().find((item) => item.id === id);
        if (player) {
          player.name = connection.name;
        }
      }
      room.aiDecisionService = AIDecisionService.fromProfile("jax", -1, decisionOptions);
      room.aiDecisionService.resetLearning();
      const started2 = room.game.startGame(room.departedPlayerIds, room.sittingOutPlayerIds);
      if (!started2) {
        throw new Error("Failed to start game.");
      }
      for (const id of room.departedPlayerIds) room.seatIndexByPlayerId.delete(id);
      room.departedPlayerIds.clear();
      room.aiDecisionService.beginHand(room.game.getSnapshot());
      const dealer2 = room.game.getPlayers().find((player) => player.isDealer);
      room.lastDealerId = dealer2?.id ?? null;
      broadcastRoom(room, buildRoomState(room));
      publishHandProgress(room);
      autoPlayFromCurrentTurn(room);
      return;
    }
    room.game = new GameStateManager({
      minBet: 10,
      blinds: { small: 5, big: 10 },
      maxPlayers: room.seatCount,
      startingChips: 1e3
    });
    room.aiDecisionService = AIDecisionService.fromProfile("jax", -1, decisionOptions);
    room.aiDecisionService.resetLearning();
    room.seatIndexByPlayerId.clear();
    room.botPlayerIds = [];
    let seatIndex = 0;
    for (const id of humanIds) {
      room.game.addPlayer({
        id,
        name: room.seatNames.get(id) ?? `Player ${id}`,
        chips: options.initialChips?.[seatIndex] ?? 1e3,
        isDealer: id === room.lastDealerId,
        isAI: false,
        position: `Seat ${seatIndex + 1}`
      });
      room.seatIndexByPlayerId.set(id, seatIndex);
      seatIndex += 1;
    }
    for (let i = 0; i < room.botCount && seatIndex < room.seatCount; i += 1) {
      const botId = room.nextBotId--;
      room.game.addPlayer({
        id: botId,
        name: `Bot ${i + 1}`,
        chips: options.initialChips?.[seatIndex] ?? 1e3,
        isDealer: botId === room.lastDealerId,
        isAI: true,
        position: `Seat ${seatIndex + 1}`
      });
      room.seatIndexByPlayerId.set(botId, seatIndex);
      room.botPlayerIds.push(botId);
      seatIndex += 1;
    }
    const started = room.game.startGame(room.departedPlayerIds, room.sittingOutPlayerIds);
    if (!started) {
      throw new Error(room.game.getHandStartAvailability().startHandBlockedReason || "Failed to start game.");
    }
    room.aiDecisionService.beginHand(room.game.getSnapshot());
    const dealer = room.game.getPlayers().find((player) => player.isDealer);
    room.lastDealerId = dealer?.id ?? null;
    broadcastRoom(room, buildRoomState(room));
    publishHandProgress(room);
    autoPlayFromCurrentTurn(room);
  };
  const handlePlayerAction = (room, playerId, action, amount) => {
    if (!room.game) {
      throw new Error("Game has not started.");
    }
    if (room.hostGrace?.isPaused) {
      throw new Error("\u623F\u4E3B\u6682\u65F6\u4E0D\u5728\u524D\u53F0\uFF0C\u724C\u684C\u5DF2\u6682\u505C\uFF1B\u8BF7\u7B49\u5F85\u623F\u4E3B\u6062\u590D\u3002");
    }
    if (room.pendingStageTransition || room.game.isBettingRoundComplete()) {
      throw new Error("Betting round is complete; waiting for the next stage.");
    }
    const currentPlayer = room.game.getCurrentPlayer();
    if (!currentPlayer || currentPlayer.id !== playerId) {
      throw new Error("Not your turn.");
    }
    const validActions = room.game.getValidActions(playerId);
    if (action !== "fold" && !validActions.includes(action)) {
      throw new Error("Action not allowed.");
    }
    const success = executeAction(room, playerId, action, amount);
    if (!success) {
      throw new Error("Action failed.");
    }
    clearPendingStageTransition(room);
    publishHandProgress(room);
    if (finalizeHandIfSinglePlayerRemaining(room)) {
      publishHandProgress(room);
      return;
    }
    if (room.game.isBettingRoundComplete()) {
      scheduleNextState(room);
      return;
    }
    room.game.nextPlayer();
    broadcastGameState(room);
    autoPlayFromCurrentTurn(room);
  };
  const closeRoom = (room, reason, endReason = "host_left") => {
    clearHostGrace(room);
    clearPendingStageTransition(room);
    clearNextHandCountdown(room);
    clearPendingBotTurn(room);
    const payload = { type: "room_closed", message: reason, reason: endReason };
    broadcastRoom(room, payload);
    for (const connection of room.connections.values()) {
      connection.roomCode = void 0;
      connection.membershipId = void 0;
      connection.sessionId = void 0;
    }
    rooms.delete(room.code);
  };
  const dropSeat = (room, playerId) => {
    room.connections.delete(playerId);
    room.joinOrder = room.joinOrder.filter((id) => id !== playerId);
    room.sittingOutPlayerIds.delete(playerId);
    room.sessions.delete(playerId);
    room.unacknowledgedResumeCredentials.delete(playerId);
    room.seatNames.delete(playerId);
  };
  const applyLeaveToCurrentHand = (room, playerId) => {
    const game = room.game;
    const player = game?.getPlayers().find((player2) => player2.id === playerId);
    const interruptedBot = room.pendingBotTurn !== null;
    clearPendingBotTurn(room);
    if (!game) return;
    const wasCurrentPlayer = game.getCurrentPlayer()?.id === playerId;
    if (player && player.chips > 0 && !isHandBettingComplete(game) && executeAction(room, playerId, "fold", 0)) {
      clearPendingStageTransition(room);
      if (wasCurrentPlayer && !game.isBettingRoundComplete()) game.nextPlayer();
      publishHandProgress(room);
      autoPlayFromCurrentTurn(room);
      return;
    }
    publishHandProgress(room);
    if (interruptedBot) autoPlayFromCurrentTurn(room);
  };
  const leaveRoom = (connection) => {
    if (!connection.roomCode) return;
    const room = rooms.get(connection.roomCode);
    if (!room) return;
    dropSeat(room, connection.id);
    connection.roomCode = void 0;
    connection.membershipId = void 0;
    connection.sessionId = void 0;
    if (room.hostId === connection.id) {
      endRoomWithReason(room, "host_left", "Room closed because host left.");
      return;
    }
    if (room.game) room.departedPlayerIds.add(connection.id);
    broadcastRoom(room, buildRoomState(room));
    if (room.hostGrace?.isPaused) {
      room.deferredLeavePlayerIds.push(connection.id);
      return;
    }
    applyLeaveToCurrentHand(room, connection.id);
  };
  const handleDisconnect = (connection) => {
    if (!connection.roomCode) return;
    const room = rooms.get(connection.roomCode);
    if (!room) return;
    room.connections.delete(connection.id);
    connection.roomCode = void 0;
    connection.membershipId = void 0;
    if (room.hostId === connection.id) {
      if (room.hostGrace) {
        pauseRoomForHostGrace(room);
        broadcastRoom(room, buildRoomState(room));
        broadcastGameState(room);
        return;
      }
      endRoomWithReason(room, "host_left", "Room closed because host left.");
      return;
    }
    room.sittingOutPlayerIds.add(connection.id);
    broadcastRoom(room, buildRoomState(room));
    applyLeaveToCurrentHand(room, connection.id);
  };
  const handleHostAppState = (state) => {
    if (state === "foreground") {
      let resumed = false;
      for (const room of rooms.values()) {
        const grace = room.hostGrace;
        if (!grace?.isPaused) continue;
        resumed = true;
        if (grace.deadline !== null && now() >= grace.deadline) {
          expireHostGrace(room);
          continue;
        }
        resumeRoomFromHostGrace(room);
        broadcastRoom(room, buildRoomState(room));
        broadcastGameState(room);
      }
      return resumed;
    }
    let paused = false;
    for (const room of rooms.values()) {
      const grace = room.hostGrace;
      if (!grace || grace.isPaused) continue;
      pauseRoomForHostGrace(room);
      paused = true;
      scheduleGraceExpiry(room);
      broadcastRoom(room, buildRoomState(room));
      broadcastGameState(room);
    }
    return paused;
  };
  const scheduleGraceExpiry = (room) => {
    const grace = room.hostGrace;
    if (!grace || grace.deadline === null) return;
    if (grace.timer) clearTimeout(grace.timer);
    grace.timer = setTimeout(() => {
      const current = room.hostGrace;
      if (!current) return;
      current.timer = null;
      if (!current.isPaused) return;
      if (current.deadline !== null && now() < current.deadline) {
        scheduleGraceExpiry(room);
        return;
      }
      expireHostGrace(room);
    }, Math.max(0, grace.deadline - now()));
  };
  const attachConnection = (transport, name) => {
    const connectionId = nextConnectionId++;
    const connection = {
      id: connectionId,
      name: name?.slice(0, 20) || `Player ${connectionId}`,
      transport,
      awaitingPong: false
    };
    connections.set(connectionId, connection);
    return connection;
  };
  const handleMessage = (connection, raw) => {
    if (connections.get(connection.id) !== connection) return;
    let payload;
    try {
      payload = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (error) {
      sendError(connection, "Invalid message format.");
      return;
    }
    if (!payload || typeof payload.type !== "string" || payload.code !== void 0 && typeof payload.code !== "string" || payload.name !== void 0 && typeof payload.name !== "string" || payload.requestId !== void 0 && (typeof payload.requestId !== "string" || payload.requestId.length > 128)) {
      sendError(connection, "Invalid message format.");
      return;
    }
    switch (payload.type) {
      case "set_name": {
        if (payload.name) {
          connection.name = payload.name.slice(0, 20);
        }
        if (connection.roomCode) {
          const room = rooms.get(connection.roomCode);
          if (room) {
            if (room.joinOrder.includes(connection.id)) {
              room.seatNames.set(connection.id, connection.name);
            }
            broadcastRoom(room, buildRoomState(room));
            if (room.game) {
              broadcastGameState(room);
            }
          }
        }
        return;
      }
      case "create_room": {
        if (connection.roomCode) {
          sendError(connection, "Already in a room.");
          return;
        }
        let code = generateRoomCode();
        while (rooms.has(code)) {
          code = generateRoomCode();
        }
        const seatCount = normalizeSeatCount(payload.seatCount);
        const botCount = normalizeBotCount(seatCount, payload.botCount);
        const botProfiles = normalizeBotTiers(payload.botProfiles, botCount, payload.memorySeats);
        const room = {
          code,
          hostId: connection.id,
          seatCount,
          botCount,
          botProfiles,
          // 新房间从空记忆开始；房间关闭后随对象一起丢弃。
          opponentMemory: new OpponentMemory(),
          memoryHandNumber: 0,
          connections: /* @__PURE__ */ new Map([[connection.id, connection]]),
          joinOrder: [connection.id],
          game: null,
          aiDecisionService: null,
          pendingBotTurn: null,
          pendingStageTransition: null,
          pendingStageTransitionAt: null,
          pendingNextHand: null,
          handNumber: 0,
          resolvedShowdownHandNumber: -1,
          showdownSummary: null,
          publicHandPlayerIds: /* @__PURE__ */ new Set(),
          seatIndexByPlayerId: /* @__PURE__ */ new Map(),
          departedPlayerIds: /* @__PURE__ */ new Set(),
          sittingOutPlayerIds: /* @__PURE__ */ new Set(),
          handledRequestIds: /* @__PURE__ */ new Set(),
          sessions: /* @__PURE__ */ new Map(),
          unacknowledgedResumeCredentials: /* @__PURE__ */ new Map(),
          seatNames: /* @__PURE__ */ new Map(),
          botPlayerIds: [],
          lastDealerId: null,
          nextBotId: -1,
          hostGrace: createHostGraceState(),
          deferredLeavePlayerIds: []
        };
        rooms.set(code, room);
        connection.roomCode = code;
        connection.membershipId = nextMembershipId++;
        connection.sessionId = generateSessionId();
        room.sessions.set(connection.id, connection.sessionId);
        room.seatNames.set(connection.id, connection.name);
        const joinedPayload = {
          type: "room_joined",
          code,
          playerId: connection.id,
          membershipId: connection.membershipId,
          sessionId: connection.sessionId,
          hostId: room.hostId,
          seatCount: room.seatCount,
          botCount: room.botCount,
          botProfiles: [...room.botProfiles]
        };
        send(connection, joinedPayload);
        broadcastRoom(room, buildRoomState(room));
        return;
      }
      case "join_room": {
        if (!payload.code) {
          sendError(connection, "Room code required.");
          return;
        }
        if (connection.roomCode) {
          sendError(connection, "Already in a room.");
          return;
        }
        const code = payload.code.toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          sendError(connection, "Room not found.");
          return;
        }
        if (room.game) {
          sendError(connection, "\u672C\u684C\u5DF2\u5F00\u59CB\uFF0C\u53C2\u4E0E\u540D\u5355\u4FDD\u6301\u4E0D\u53D8\uFF1B\u8BF7\u8FD4\u56DE\u5927\u5385\u91CD\u65B0\u5EFA\u623F\u3002");
          return;
        }
        const maxHumans = room.seatCount - room.botCount;
        if (room.joinOrder.length >= maxHumans) {
          sendError(connection, "Room is full.");
          return;
        }
        room.connections.set(connection.id, connection);
        room.joinOrder.push(connection.id);
        connection.roomCode = room.code;
        connection.membershipId = nextMembershipId++;
        connection.sessionId = generateSessionId();
        room.sessions.set(connection.id, connection.sessionId);
        room.seatNames.set(connection.id, connection.name);
        const joinedPayload = {
          type: "room_joined",
          code: room.code,
          playerId: connection.id,
          membershipId: connection.membershipId,
          sessionId: connection.sessionId,
          hostId: room.hostId,
          seatCount: room.seatCount,
          botCount: room.botCount,
          botProfiles: [...room.botProfiles]
        };
        send(connection, joinedPayload);
        broadcastRoom(room, buildRoomState(room));
        if (room.game) {
          broadcastGameState(room);
        }
        return;
      }
      case "leave_room": {
        if (connection.roomCode && payload.membershipId === void 0) {
          sendError(connection, "\u8BF7\u5237\u65B0\u8054\u673A\u9875\u9762\u540E\u518D\u8FD4\u56DE\u5927\u5385\u3002");
          return;
        }
        if (connection.membershipId === void 0 || payload.membershipId !== connection.membershipId) return;
        leaveRoom(connection);
        send(connection, { type: "room_left" });
        return;
      }
      case "configure_room": {
        if (!connection.roomCode) {
          sendError(connection, "Not in a room.");
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (room.hostId !== connection.id) {
          sendError(connection, "Only host can configure room.");
          return;
        }
        const seatCount = normalizeSeatCount(payload.seatCount);
        let botCount = normalizeBotCount(seatCount, payload.botCount);
        const humanCount = room.joinOrder.length;
        if (humanCount > seatCount) {
          sendError(connection, `\u5EA7\u4F4D\u6570\u4E0D\u80FD\u5C0F\u4E8E\u5DF2\u5728\u684C\u7684\u771F\u4EBA\u6570\u91CF\uFF08\u5F53\u524D ${humanCount} \u4EBA\uFF09\u3002`);
          return;
        }
        if (humanCount > seatCount - botCount) {
          botCount = Math.max(0, seatCount - humanCount);
        }
        if (room.game && (seatCount !== room.seatCount || botCount !== room.botCount)) {
          sendError(connection, "\u672C\u684C\u5DF2\u5F00\u59CB\uFF0C\u5EA7\u4F4D\u4E0E\u53C2\u4E0E\u540D\u5355\u4FDD\u6301\u4E0D\u53D8\uFF1B\u8BF7\u8FD4\u56DE\u5927\u5385\u91CD\u65B0\u5EFA\u623F\u3002");
          return;
        }
        const botProfiles = normalizeBotTiers(
          payload.botProfiles !== void 0 ? payload.botProfiles : room.botProfiles,
          botCount,
          payload.memorySeats
        );
        if (room.game && botProfiles.some((tier, index) => tier !== room.botProfiles[index])) {
          sendError(connection, "\u672C\u684C\u5DF2\u5F00\u59CB\uFF0C\u7535\u8111\u73A9\u5BB6\u6863\u4F4D\u4FDD\u6301\u4E0D\u53D8\uFF1B\u8BF7\u8FD4\u56DE\u5927\u5385\u91CD\u65B0\u5EFA\u623F\u3002");
          return;
        }
        room.seatCount = seatCount;
        room.botCount = botCount;
        room.botProfiles = botProfiles;
        broadcastRoom(room, buildRoomState(room));
        return;
      }
      case "start_game": {
        if (!connection.roomCode) {
          sendError(connection, "Not in a room.");
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (room.hostId !== connection.id) {
          sendError(connection, "Only host can start the game.");
          return;
        }
        if (room.hostGrace?.isPaused) {
          sendError(connection, "\u623F\u4E3B\u6682\u65F6\u4E0D\u5728\u524D\u53F0\uFF0C\u724C\u684C\u5DF2\u6682\u505C\uFF1B\u8BF7\u7B49\u5F85\u623F\u4E3B\u6062\u590D\u3002");
          return;
        }
        if (payload.handNumber !== void 0 && payload.handNumber !== room.handNumber) return;
        if (room.game?.getState() === "showdown" && payload.handNumber === void 0) {
          sendError(connection, "\u8BF7\u5237\u65B0\u8054\u673A\u9875\u9762\u540E\u518D\u63D0\u524D\u53D1\u724C\u3002");
          return;
        }
        try {
          handleStartGame(room);
        } catch (error) {
          sendError(connection, error?.message || "Failed to start game.");
        }
        return;
      }
      case "player_action": {
        if (!connection.roomCode) {
          sendError(connection, "Not in a room.");
          return;
        }
        const room = rooms.get(connection.roomCode);
        if (!room) return;
        if (!payload.action) {
          sendError(connection, "Missing action.");
          return;
        }
        const requestKey = payload.requestId ? `${connection.id}:${payload.requestId}` : null;
        if (requestKey && room.handledRequestIds.has(requestKey)) return;
        try {
          handlePlayerAction(room, connection.id, payload.action, payload.amount || 0);
        } catch (error) {
          sendError(connection, error?.message || "Action failed.");
          return;
        }
        if (requestKey) {
          room.handledRequestIds.add(requestKey);
          if (room.handledRequestIds.size > REQUEST_ID_MEMORY) {
            const oldest = room.handledRequestIds.values().next().value;
            if (oldest !== void 0) room.handledRequestIds.delete(oldest);
          }
        }
        return;
      }
      case "resume_session": {
        handleResumeSession(connection, payload);
        return;
      }
      case "ack_session": {
        const room = connection.roomCode ? rooms.get(connection.roomCode) : void 0;
        if (room?.connections.get(connection.id) === connection && connection.sessionId && payload.sessionId === connection.sessionId) {
          room.unacknowledgedResumeCredentials.delete(connection.id);
        }
        return;
      }
      case "ping": {
        send(connection, { type: "pong" });
        return;
      }
      case "show_hand": {
        const room = connection.roomCode ? rooms.get(connection.roomCode) : void 0;
        if (!room || payload.code !== room.code || payload.handNumber !== room.handNumber || payload.playerId !== void 0 && payload.playerId !== connection.id) {
          sendError(connection, "Show Hand request does not match your current hand.");
          return;
        }
        const player = room.game?.getPlayers().find((player2) => player2.id === connection.id);
        if (!canTableOwnHand(room, player)) {
          sendError(connection, "You can only show your own hand after settlement.");
          return;
        }
        if (!room.publicHandPlayerIds.has(connection.id)) {
          room.publicHandPlayerIds.add(connection.id);
          broadcastGameState(room);
        }
        return;
      }
      default:
        sendError(connection, "Unknown message type.");
    }
  };
  const handleResumeSession = (connection, payload) => {
    if (connection.roomCode) {
      sendError(connection, "Already in a room.");
      return false;
    }
    const code = payload.code?.toUpperCase();
    const expired = (message, reason = "invalid_session") => {
      const body = { type: "session_expired", code: code ?? "", message, reason };
      send(connection, body);
      return false;
    };
    if (!code) return expired("\u7F3A\u5C11\u623F\u95F4\u53F7\uFF0C\u65E0\u6CD5\u91CD\u8FDE\u3002");
    if (!payload.sessionId) return expired("\u672C\u673A\u6CA1\u6709\u4FDD\u5B58\u7684\u91CD\u8FDE\u51ED\u636E\uFF0C\u8BF7\u8BA9\u623F\u4E3B\u91CD\u65B0\u9080\u8BF7\u3002");
    const room = rooms.get(code);
    if (!room) return expired("\u623F\u95F4\u5DF2\u7ED3\u675F\uFF0C\u8BF7\u8BA9\u623F\u4E3B\u91CD\u65B0\u5EFA\u623F\u3002", "room_ended");
    const seatedId = room.joinOrder.find((id) => room.sessions.get(id) === payload.sessionId || !room.connections.has(id) && room.unacknowledgedResumeCredentials.get(id) === payload.sessionId);
    if (seatedId === void 0) return expired("\u91CD\u8FDE\u51ED\u636E\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u52A0\u5165\u3002");
    if (seatedId === room.hostId && !room.hostGrace) {
      return expired("\u623F\u4E3B\u4F1A\u8BDD\u65E0\u6CD5\u91CD\u8FDE\uFF0C\u8BF7\u91CD\u65B0\u5EFA\u623F\u3002");
    }
    const previous = room.connections.get(seatedId);
    if (previous) {
      connections.delete(previous.id);
      previous.transport.close("Replaced by a newer connection.");
    }
    if (connection.id !== seatedId) {
      connections.delete(connection.id);
      connection.id = seatedId;
      connections.set(seatedId, connection);
    }
    const sessionId = generateSessionId();
    connection.name = room.seatNames.get(seatedId) ?? connection.name;
    connection.roomCode = room.code;
    connection.membershipId = nextMembershipId++;
    connection.sessionId = sessionId;
    room.connections.set(seatedId, connection);
    room.sessions.set(seatedId, sessionId);
    room.unacknowledgedResumeCredentials.set(seatedId, payload.sessionId);
    room.sittingOutPlayerIds.delete(seatedId);
    room.departedPlayerIds.delete(seatedId);
    const payloadOut = {
      type: "session_resumed",
      requiresCredentialAck: true,
      code: room.code,
      playerId: seatedId,
      membershipId: connection.membershipId,
      sessionId,
      hostId: room.hostId,
      seatCount: room.seatCount,
      botCount: room.botCount,
      botProfiles: [...room.botProfiles]
    };
    send(connection, payloadOut);
    broadcastRoom(room, buildRoomState(room));
    publishHandProgress(room);
    return true;
  };
  const detachConnection = (connection) => {
    if (connections.get(connection.id) !== connection) return;
    connections.delete(connection.id);
    handleDisconnect(connection);
  };
  return {
    attachConnection,
    handleMessage,
    detachConnection,
    /**
     * 房主切到后台 / 回到前台。只有声明了 `hostGraceMs` 的适配层（APK）会调用。
     *
     * 重复的同向信号不重复生效：已在暂停中收到 background 或未暂停收到
     * foreground 时都不会重新计时或重复恢复。
     */
    handleHostAppState,
    /** 当前是否有房间处于房主宽限暂停中；供适配层决定是否需要等待提示。 */
    isHostPaused: () => Array.from(rooms.values()).some((room) => room.hostGrace?.isPaused === true),
    close: () => {
      for (const room of rooms.values()) {
        clearHostGrace(room);
        clearPendingStageTransition(room);
        clearNextHandCountdown(room);
        clearPendingBotTurn(room);
      }
      rooms.clear();
      for (const connection of connections.values()) connection.transport.close("Server shutting down.");
      connections.clear();
    }
  };
};

// server/talibusRuntime.ts
import { Worker } from "worker_threads";
var MAX_WAITING = 8;
function createTalibusServerRuntime() {
  const queue = [];
  let worker;
  let active;
  let running;
  let closed = false;
  const startWorker = () => {
    const started = new Worker(new URL("./talibus.worker.js", import.meta.url), { execArgv: [] });
    started.on("error", () => {
    });
    started.once("exit", () => {
      if (worker === started) worker = void 0;
    });
    return started;
  };
  const run = async (job) => {
    let responded = false;
    try {
      const current = worker ?? (worker = startWorker());
      const reply = await new Promise((resolve, reject) => {
        const exit = (code) => reject(new Error(`Talibus worker exited (${code})`));
        current.once("message", resolve);
        current.once("error", reject);
        current.once("exit", exit);
        job.stop = reject;
        const cleanup = job.cleanup;
        job.cleanup = () => {
          cleanup();
          current.off("message", resolve);
          current.off("error", reject);
          current.off("exit", exit);
        };
        current.postMessage(job.input);
      });
      responded = true;
      if ("error" in reply) throw new Error(reply.error);
      job.resolve(reply.output);
    } catch (error) {
      job.reject(error);
    } finally {
      if (!responded && worker) {
        await worker.terminate();
        worker = void 0;
      }
      job.cleanup();
    }
  };
  function drain() {
    if (closed || running || queue.length === 0) return;
    const job = queue.shift();
    active = job;
    running = run(job).finally(() => {
      active = void 0;
      running = void 0;
      drain();
    });
  }
  const infer = async (input, signal) => {
    signal.throwIfAborted();
    if (closed) throw new Error("Talibus worker is closed");
    if (queue.length >= MAX_WAITING) throw new Error("Talibus worker queue is full");
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (job.stop) {
          job.stop(signal.reason);
        } else {
          const index = queue.indexOf(job);
          if (index !== -1) queue.splice(index, 1);
          job.cleanup();
          reject(signal.reason);
        }
      };
      const job = { input, resolve, reject, cleanup: () => signal.removeEventListener("abort", abort) };
      signal.addEventListener("abort", abort, { once: true });
      queue.push(job);
      drain();
    });
  };
  const close = async () => {
    closed = true;
    const error = new Error("Talibus worker is closed");
    for (const job of queue.splice(0)) {
      job.cleanup();
      job.reject(error);
    }
    active?.stop?.(error);
    await running;
    if (worker) {
      await worker.terminate();
      worker = void 0;
    }
  };
  return { infer, close };
}

// server/createPokerServer.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var createPokerServer = (options = {}) => {
  const talibusRuntime = createTalibusServerRuntime();
  const hub = createPokerHub({ ...options, infer: options.infer ?? talibusRuntime.infer });
  const app = express();
  const server2 = http.createServer(app);
  const wss = new WebSocketServer({ server: server2, path: "/ws" });
  const distDir = path.resolve(__dirname, "../dist");
  app.use(express.static(distDir));
  app.get("*", (req, res) => {
    res.sendFile(path.join(distDir, "index.html"));
  });
  const connectionsBySocket = /* @__PURE__ */ new Map();
  wss.on("connection", (ws) => {
    const transport = {
      isOpen: () => ws.readyState === WebSocket.OPEN,
      send: (data) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data);
      },
      close: () => ws.close()
    };
    const connection = hub.attachConnection(transport);
    connectionsBySocket.set(ws, connection);
    ws.on("pong", () => {
      connection.awaitingPong = false;
    });
    ws.on("message", (message) => {
      hub.handleMessage(connection, message.toString());
    });
    ws.on("close", () => {
      connectionsBySocket.delete(ws);
      hub.detachConnection(connection);
    });
  });
  const heartbeat = setInterval(() => {
    for (const [ws, connection] of connectionsBySocket) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (connection.awaitingPong) {
        ws.terminate();
        continue;
      }
      connection.awaitingPong = true;
      ws.ping();
    }
  }, options.heartbeatIntervalMs ?? 15e3);
  heartbeat.unref();
  wss.once("close", () => clearInterval(heartbeat));
  return {
    server: server2,
    close: async () => {
      clearInterval(heartbeat);
      hub.close();
      await Promise.all([
        new Promise((resolve, reject) => wss.close((error) => error ? reject(error) : resolve())),
        new Promise((resolve, reject) => server2.close((error) => error ? reject(error) : resolve())),
        talibusRuntime.close()
      ]);
    }
  };
};

// server/index.ts
var { server } = createPokerServer();
var PORT = Number(process.env.PORT) || 3e3;
server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
