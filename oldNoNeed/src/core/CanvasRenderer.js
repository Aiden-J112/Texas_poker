class CanvasRenderer {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx = this.canvas.getContext('2d');
    this.cardWidth = 100;
    this.cardHeight = 140;
    this.cardSpacing = 20;
    this.suitColors = {
      hearts: '#ff0000',
      diamonds: '#ff0000',
      clubs: '#000000',
      spades: '#000000'
    };
  }

  resizeCanvas(width, height) {
    this.canvas.width = width;
    this.canvas.height = height;
  }

  clearCanvas() {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  drawCard(card, x, y, faceUp = true, scale = 1) {
    if (faceUp) {
      this.drawCardFace(card, x, y, scale);
    } else {
      this.drawCardBack(x, y, scale);
    }
  }

  drawCardBack(x, y, scale = 1) {
    // 计算缩放后的卡牌尺寸
    const scaledWidth = this.cardWidth * scale;
    const scaledHeight = this.cardHeight * scale;
    
    // 绘制牌背
    this.ctx.fillStyle = '#336699';
    this.ctx.fillRect(x, y, scaledWidth, scaledHeight);
    this.ctx.strokeStyle = '#ffffff';
    this.ctx.lineWidth = 2 * scale;
    this.ctx.strokeRect(x, y, scaledWidth, scaledHeight);
    
    // 添加图案
    this.ctx.fillStyle = '#ffffff';
    this.ctx.font = `${20 * scale}px Arial`;
    this.ctx.textAlign = 'center';
    this.ctx.fillText('♠', x + scaledWidth / 2, y + scaledHeight / 2 - 20 * scale);
    this.ctx.fillText('♥', x + scaledWidth / 2, y + scaledHeight / 2);
    this.ctx.fillText('♦', x + scaledWidth / 2, y + scaledHeight / 2 + 20 * scale);
  }

  drawCardFace(card, x, y, scale = 1) {
    // 计算缩放后的卡牌尺寸
    const scaledWidth = this.cardWidth * scale;
    const scaledHeight = this.cardHeight * scale;
    
    // 绘制牌面
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillRect(x, y, scaledWidth, scaledHeight);
    this.ctx.strokeStyle = '#000000';
    this.ctx.lineWidth = 2 * scale;
    this.ctx.strokeRect(x, y, scaledWidth, scaledHeight);
    
    // 绘制花色和点数
    const color = this.suitColors[card.suit];
    this.ctx.fillStyle = color;
    this.ctx.font = `${20 * scale}px Arial`;
    this.ctx.textAlign = 'left';
    this.ctx.fillText(card.rank, x + 10 * scale, y + 25 * scale);
    this.ctx.fillText(this.getSuitSymbol(card.suit), x + 10 * scale, y + 45 * scale);
    
    // 绘制中间的花色
    this.ctx.font = `${40 * scale}px Arial`;
    this.ctx.textAlign = 'center';
    this.ctx.fillText(this.getSuitSymbol(card.suit), x + scaledWidth / 2, y + scaledHeight / 2 + 10 * scale);
    
    // 绘制右下角的花色和点数（倒置）
    this.ctx.save();
    this.ctx.translate(x + scaledWidth, y + scaledHeight);
    this.ctx.rotate(Math.PI);
    this.ctx.font = `${20 * scale}px Arial`;
    this.ctx.textAlign = 'left';
    this.ctx.fillText(card.rank, 10 * scale, 25 * scale);
    this.ctx.fillText(this.getSuitSymbol(card.suit), 10 * scale, 45 * scale);
    this.ctx.restore();
  }

  getSuitSymbol(suit) {
    const symbols = {
      hearts: '♥',
      diamonds: '♦',
      clubs: '♣',
      spades: '♠'
    };
    return symbols[suit] || '?';
  }

  drawCommunityCards(cards, x, y, scale = 1) {
    const scaledSpacing = this.cardSpacing * scale;
    cards.forEach((card, index) => {
      const scaledWidth = this.cardWidth * scale;
      this.drawCard(card, x + index * (scaledWidth + scaledSpacing), y, true, scale);
    });
  }

  drawPlayerCards(player, x, y, faceUp = true, scale = 1) {
    const scaledSpacing = this.cardSpacing * scale;
    player.cards.forEach((card, index) => {
      const scaledWidth = this.cardWidth * scale;
      this.drawCard(card, x + index * (scaledWidth + scaledSpacing), y, faceUp, scale);
    });
  }

  drawPot(pot, x, y) {
    this.ctx.fillStyle = '#000000';
    this.ctx.font = '24px Arial';
    this.ctx.textAlign = 'center';
    this.ctx.fillText(`Pot: $${pot}`, x, y);
  }

  drawPlayerInfo(player, x, y) {
    this.ctx.fillStyle = '#000000';
    this.ctx.font = '16px Arial';
    this.ctx.textAlign = 'left';
    this.ctx.fillText(`${player.name}: $${player.chips}`, x, y);
    if (player.inGame) {
      this.ctx.fillText(`In Pot: $${player.chipsInPot}`, x, y + 20);
    } else {
      this.ctx.fillText('Folded', x, y + 20);
    }
  }

  drawGameState(state, x, y) {
    this.ctx.fillStyle = '#000000';
    this.ctx.font = '20px Arial';
    this.ctx.textAlign = 'center';
    this.ctx.fillText(`State: ${state}`, x, y);
  }

  drawActionButtons(x, y, actions) {
    const buttonWidth = 80;
    const buttonHeight = 40;
    const buttonSpacing = 10;

    actions.forEach((action, index) => {
      const buttonX = x + index * (buttonWidth + buttonSpacing);
      
      // 绘制按钮背景
      this.ctx.fillStyle = '#4CAF50';
      this.ctx.fillRect(buttonX, y, buttonWidth, buttonHeight);
      this.ctx.strokeStyle = '#000000';
      this.ctx.lineWidth = 2;
      this.ctx.strokeRect(buttonX, y, buttonWidth, buttonHeight);
      
      // 绘制按钮文本
      this.ctx.fillStyle = '#ffffff';
      this.ctx.font = '14px Arial';
      this.ctx.textAlign = 'center';
      this.ctx.fillText(action, buttonX + buttonWidth / 2, y + buttonHeight / 2 + 5);
    });
  }

  drawHandDescription(player, x, y) {
    this.ctx.fillStyle = '#000000';
    this.ctx.font = '14px Arial';
    this.ctx.textAlign = 'left';
    this.ctx.fillText(`牌型: ${player.hand.name}`, x, y);
  }

  drawButton(x, y, text, width = 100, height = 40) {
    // 绘制按钮背景
    this.ctx.fillStyle = '#4CAF50';
    this.ctx.fillRect(x, y, width, height);
    this.ctx.strokeStyle = '#000000';
    this.ctx.lineWidth = 2;
    this.ctx.strokeRect(x, y, width, height);
    
    // 绘制按钮文本
    this.ctx.fillStyle = '#ffffff';
    this.ctx.font = '14px Arial';
    this.ctx.textAlign = 'center';
    this.ctx.fillText(text, x + width / 2, y + height / 2 + 5);
  }

  animateCardDeal(card, startX, startY, endX, endY, duration = 1000) {
    return new Promise((resolve) => {
      const startTime = performance.now();
      
      const animate = (currentTime) => {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        
        const x = startX + (endX - startX) * progress;
        const y = startY + (endY - startY) * progress;
        
        this.clearCanvas();
        this.drawCard(card, x, y);
        
        if (progress < 1) {
          requestAnimationFrame(animate);
        } else {
          resolve();
        }
      };
      
      requestAnimationFrame(animate);
    });
  }

  animateCardFlip(card, x, y, duration = 500) {
    return new Promise((resolve) => {
      const startTime = performance.now();
      
      const animate = (currentTime) => {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const scaleX = Math.cos(progress * Math.PI);
        
        this.ctx.save();
        this.ctx.translate(x + this.cardWidth / 2, y + this.cardHeight / 2);
        this.ctx.scale(scaleX, 1);
        this.ctx.translate(-(x + this.cardWidth / 2), -(y + this.cardHeight / 2));
        
        if (progress < 0.5) {
          this.drawCardBack(x, y);
        } else {
          this.drawCardFace(card, x, y);
        }
        
        this.ctx.restore();
        
        if (progress < 1) {
          requestAnimationFrame(animate);
        } else {
          resolve();
        }
      };
      
      requestAnimationFrame(animate);
    });
  }
}

export default CanvasRenderer;